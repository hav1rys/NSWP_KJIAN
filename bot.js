import {
  Client, GatewayIntentBits, Events, ChannelType, PermissionFlagsBits, Partials,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder,
  TextInputStyle, EmbedBuilder, SlashCommandBuilder, REST, Routes, escapeMarkdown, StringSelectMenuBuilder
} from 'discord.js';
import { config, saveConfig, token, one, all, run } from './store.js';
import { formPanel, formModal, customEmbed, submitForm, voiceHub } from './extensions.js';
import { createPersonalVoice, voiceControl, voiceControlSubmit, voiceControlSelect,
  forgetVoicePanel, upgradeVoiceChannel, VoiceControlError } from './voice-controls.js';
import { canReview, canManageClan, submissionError, fieldError } from './checks.js';
import { saveMember, rosterChanged, listRoster, excludeMember, discordRolesChanged, scheduleClanRoleSync,
  memberPresenceChanged } from './roster.js';
import { clanManagedRoles, admissionRoles } from './roster-groups.js';
import { handleConflict, stopConflictWorker } from './conflicts.js';
import { resolveBusiness } from './business-ledger.js';
import { conflictCommands, conflictAutocomplete, handleConflictCommand } from './conflict-commands.js';
import { setAuditGuild, clearAuditGuild, auditBotError, auditEvent } from './clan-audit.js';
import { handleStatsInteraction, pruneOpponents } from './opponent-stats.js';

let client = null;
let opponentCleanup;
let generation = 0;
const reviewing = new Set();
const voiceQueues = new Map();
const logLines = [];
export function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  logLines.push(line);
  if (logLines.length > 500) logLines.shift();
  if (/ошибк|не удалось|unknown member|unknown channel|unknown role|missing permissions|missing access|disallowed intents|недоступен|недоступна/iu.test(message)) {
    auditBotError(message);
  }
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
  const details = one('SELECT * FROM form_details WHERE application=?', row.id);
  if (details) return customEmbed(row, details);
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
  const channel = await i.guild.channels.fetch(cfg.review_channel || cfg.application_channel);
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error('Канал заявок недоступен');
  const blocked = submissionError(i.guildId, i.user.id);
  if (blocked) return i.editReply(blocked);
  for (const key of ['name', 'nick', 'uid', 'hours', 'frequency', 'screenshot']) {
    const error = fieldError(kind, key, field(key));
    if (error) return i.editReply(`${key}: ${error}`);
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
  if (!canReview(i)) {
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
      const details = one('SELECT * FROM form_details WHERE application=?', row.id);
      const form = cfg.forms.find(f => f.id === (details?.form_id || row.kind));
      const roles = admissionRoles(cfg, form);
      const template = form?.nickname_template || '';
      if (roles.length || template) {
        const member = await i.guild.members.fetch(row.user);
        if (roles.length) await member.roles.add(roles, 'Заявка одобрена');
        if (template) {
          const values = { name: row.name || '', nick: row.nick || '' };
          if (details) JSON.parse(details.answers).forEach((a, index) => {
            values[a.id] = a.value; values['field' + (index + 1)] = a.value;
          });
          const nickname = template.replace(/\{([a-zA-Z0-9_-]+)\}/g, (_, key) => values[key] || '')
            .replace(/\s+/g, ' ').trim().slice(0, 32);
          if (nickname) await member.setNickname(nickname, 'Заявка одобрена');
        }
      }
      const content = `**${safe(row.name).slice(0, 100)}** · <@${row.user}>\nТип: ${row.kind === 'player' ? 'Игрок' : row.kind === 'software' ? 'Софтёр' : 'Участник'}`
        + (row.nick ? ` · Ник: ${safe(row.nick).slice(0, 100)}` : '');
      let msg = previous?.message ? await channel.messages.fetch(previous.message).catch(() => null) : null;
      if (msg) await msg.edit({ content, allowedMentions: noMentions });
      else msg = await channel.send({ content, allowedMentions: noMentions });
      run('INSERT OR REPLACE INTO members (guild,user,application,message) VALUES (?,?,?,?)',
        i.guildId, row.user, row.id, msg.id);
    }
    run('UPDATE applications SET status=? WHERE id=?', status, row.id);
    if (status === 'approved') rosterChanged();
    run('INSERT OR REPLACE INTO review_events (application,guild,user,status,reviewed_at) VALUES (?,?,?,?,?)',
      row.id, i.guildId, row.user, status, Date.now());
    auditEvent(i.guildId, 'Заявка рассмотрена', 'Заявка №' + row.id + ' · ' +
      (status === 'approved' ? 'Одобрена' : 'Отклонена') + ' · участник ' + row.user, i.user.id);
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
  const existing = cfg.voice_hubs[0]?.id;
  let lobby = selected || (existing ? await i.guild.channels.fetch(existing).catch(() => null) : null);
  if (lobby?.type !== ChannelType.GuildVoice) {
    lobby = await i.guild.channels.create({ name: '➕ Создать войс', type: ChannelType.GuildVoice });
  }
  run('INSERT OR REPLACE INTO settings (guild,lobby) VALUES (?,?)', i.guildId, lobby.id);
  if (!cfg.voice_hubs.some(h => h.id === lobby.id)) {
    saveConfig({ ...config(), voice_hubs: [...cfg.voice_hubs, { id: lobby.id, template: '🔊 {user}', limit: 0, controls: true }] });
  }
  await publishForms(i.guildId);
  await i.editReply(`Панель опубликована. Канал входа: <#${lobby.id}>`);
}
async function addClanMember(i, cfg) {
  if (!canManageClan(i)) return i.reply({ content: 'Нужна роль лидера или офицера.', ephemeral: true });
  const type = i.options.getString('тип', true), user = i.options.getUser('участник', true);
  const name = i.options.getString('имя', true), nick = i.options.getString('ник') || '', uid = i.options.getString('uid') || '';
  if (type !== 'software' && (!nick || !uid)) {
    return i.reply({ content: 'Для участника укажи игровой ник и UID.', ephemeral: true });
  }
  await i.deferReply({ ephemeral: true });
  try {
    await addFromRoster(i.guild, user.id, type, name, nick, uid, cfg);
    await i.editReply('Участник добавлен в состав.');
  } catch (e) { await i.editReply(e.message); }
}
async function addFromRoster(guild, userId, type, name, nick, uid, cfg) {
  const form = cfg.forms.find(f => f.id === (type === 'software' ? 'software' : 'player'));
  if (!form) throw new Error('Нужная форма не настроена.');
  if (listRoster().some(r => r.id === userId)) throw new Error('Этот человек уже в составе.');
  const member = await guild.members.fetch({ user: userId, force: true });
  if (member.user.bot) throw new Error('Нельзя добавить бота.');
  const managed = [...cfg.forms.flatMap(f => f.approved_roles || []), ...clanManagedRoles(cfg)];
  if (managed.some(id => member.roles.cache.has(id))) {
    throw new Error('У человека уже есть роль клана. Используй панель.');
  }
  await saveMember(userId, form.id, { name, nick, uid, __rank: type },
    admissionRoles(cfg, form), true, true);
}
async function rosterButton(i) {
  if (!canManageClan(i)) return i.reply({ content: 'Нужна роль лидера или офицера.', ephemeral: true });
  const type = i.customId.split(':')[1];
  if (!['member', 'software', 'exclude', 'edit'].includes(type)) return;
  const modal = new ModalBuilder().setCustomId('clanmanageform:' + type)
    .setTitle(type === 'edit' ? 'Изменить участника' : type === 'exclude' ? 'Исключить из клана' : type === 'software' ? 'Добавить софтера' : 'Добавить участника');
  const fields = [['id', 'Discord ID']];
  if (!['exclude', 'edit'].includes(type)) fields.push(['name', 'Имя']);
  if (type === 'member') fields.push(['nick', 'Игровой ник'], ['uid', 'UID']);
  for (const [id, label] of fields) modal.addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short)
      .setRequired(true).setMaxLength(id === 'id' ? 20 : 80)));
  return i.showModal(modal);
}
async function rosterButtonSubmit(i, cfg) {
  if (!canManageClan(i)) return i.reply({ content: 'Нужна роль лидера или офицера.', ephemeral: true });
  const type = i.customId.split(':')[1], value = key => i.fields.getTextInputValue(key).trim();
  const id = value('id');
  if (!/^\d{17,20}$/.test(id)) return i.reply({ content: 'Укажи Discord ID.', ephemeral: true });
  if (type === 'edit') {
    const entry = listRoster().find(r => r.id === id);
    if (!entry) return i.reply({ content: 'Человек не найден в составе.', ephemeral: true });
    const menu = new StringSelectMenuBuilder().setCustomId('claneditpick:' + id)
      .setPlaceholder('Выбери поле для изменения')
      .addOptions(editFields(entry, cfg).map(f => ({ label: f.label.slice(0, 100), value: f.id })));
    return i.reply({ content: 'Что изменить у <@' + id + '>?', allowedMentions: { parse: [] },
      components: [new ActionRowBuilder().addComponents(menu)], ephemeral: true });
  }
  await i.deferReply({ ephemeral: true });
  try {
    if (type === 'exclude') await excludeMember(id);
    else if (['member', 'software'].includes(type)) {
      await addFromRoster(i.guild, id, type, value('name'), type === 'member' ? value('nick') : '',
        type === 'member' ? value('uid') : '', cfg);
    } else throw new Error('Неизвестное действие.');
    await i.editReply(type === 'exclude' ? 'Человек исключён из клана.' : 'Человек добавлен в состав.');
  } catch (e) { await i.editReply(e.message); }
}
function editFields(entry, cfg) {
  const form = cfg.forms.find(f => f.id === entry.form_id);
  const fields = new Map([
    ['name', { id: 'name', label: 'Имя' }], ['nick', { id: 'nick', label: 'Игровой ник' }],
    ['uid', { id: 'uid', label: 'UID' }], ['extra_id', { id: 'extra_id', label: 'Дополнительный ID' }]
  ]);
  for (const f of form?.fields || []) {
    if (/^[a-zA-Z0-9_-]{1,36}$/.test(f.id) && !f.id.startsWith('__') && !fields.has(f.id)) fields.set(f.id, f);
  }
  return [...fields.values()].slice(0, 25);
}
async function editRosterField(i, cfg) {
  if (!canManageClan(i)) return i.reply({ content: 'Нужна роль лидера или офицера.', ephemeral: true });
  const [, id, key] = i.customId.split(':');
  const entry = listRoster().find(r => r.id === id);
  const fieldId = i.isStringSelectMenu() ? i.values[0] : key;
  const field = entry && editFields(entry, cfg).find(f => f.id === fieldId);
  if (!field) return i.reply({ content: 'Поле или участник больше недоступны.', ephemeral: true });
  if (i.isStringSelectMenu()) {
    const input = new TextInputBuilder().setCustomId('value').setLabel(field.label.slice(0, 45))
      .setStyle(TextInputStyle.Paragraph).setRequired(fieldId === 'name').setMaxLength(1000);
    if (entry.values[fieldId]) input.setValue(String(entry.values[fieldId]).slice(0, 1000));
    return i.showModal(new ModalBuilder().setCustomId('claneditform:' + id + ':' + fieldId)
      .setTitle('Изменить данные').addComponents(new ActionRowBuilder().addComponents(input)));
  }
  const value = i.fields.getTextInputValue('value').trim();
  const error = value && fieldError(entry.form_id, fieldId, value);
  if (error || (fieldId === 'name' && !value)) return i.reply({ content: error || 'Имя не может быть пустым.', ephemeral: true });
  if (value && field.validation === 'number' && !/^\d+(?:[.,]\d+)?$/.test(value)) {
    return i.reply({ content: 'Введи число.', ephemeral: true });
  }
  if (value && field.validation === 'url') {
    try { if (!['http:', 'https:'].includes(new URL(value).protocol)) throw new Error(); }
    catch { return i.reply({ content: 'Введи ссылку HTTP или HTTPS.', ephemeral: true }); }
  }
  await i.deferReply({ ephemeral: true });
  try {
    await saveMember(id, entry.form_id, { ...entry.values, [fieldId]: value }, [], false,
      ['name', 'nick'].includes(fieldId));
    await i.editReply('Поле сохранено. Для следующего изменения снова нажми «Изменить».');
  } catch (e) { await i.editReply(e.message); }
}
async function voiceUpdate(before, after, cfg) {
  if (after.member?.user.bot || before.channelId === after.channelId) return;
  if (cfg.guild_id && after.guild.id !== cfg.guild_id) return;
  const guild = after.guild;
  const hub = voiceHub(after.channelId);
  if (hub && after.member?.voice.channelId === after.channelId) {
    await createPersonalVoice(after.member, hub);
  }
  if (before.channelId && one('SELECT channel FROM voices WHERE channel=?', before.channelId)) {
    const channel = guild.channels.cache.get(before.channelId);
    if (!channel) {
      run('DELETE FROM voices WHERE channel=?', before.channelId);
      forgetVoicePanel(before.channelId);
    }
    else if (!channel.members.size) {
      await channel.delete('Пустой временный войс');
      run('DELETE FROM voices WHERE channel=?', before.channelId);
      forgetVoicePanel(before.channelId);
    }
  }
}
export function targetGuild(id) {
  if (!client?.isReady()) throw new Error('Сначала подключи бота к Discord.');
  const guild = id ? client.guilds.cache.get(id) : client.guilds.cache.first();
  if (!guild) throw new Error('Сервер Discord недоступен.');
  return guild;
}
export async function memberRoles(userId) {
  const guild = targetGuild(config().guild_id);
  const member = await guild.members.fetch({ user: userId, force: true });
  return [...member.roles.cache.keys()];
}
let resourceCache, resourcePending;
function initializeRankRoles(guild) {
  if (!guild) return;
  const cfg = config(), layout = { ...(cfg.roster_layout || {}) };
  const normalize = name => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const names = { leader_roles: 'лидер', officer_roles: 'офицер', fighter_roles: 'боец',
    recruit_roles: 'новобранец', clan_roles: 'соклановец' };
  let changed = false;
  for (const [key, name] of Object.entries(names)) {
    if (layout[key]?.length) continue;
    const matches = [...guild.roles.cache.values()].filter(role => !role.managed && role.id !== guild.id && normalize(role.name) === name);
    if (matches.length === 1) { layout[key] = [matches[0].id]; changed = true; }
  }
  const shared = new Set(layout.clan_roles || []);
  for (const key of ['leader_roles', 'officer_roles', 'fighter_roles', 'recruit_roles', 'software_roles']) {
    if (!Array.isArray(layout[key])) continue;
    const filtered = layout[key].filter(id => !shared.has(id));
    if (filtered.length !== layout[key].length) { layout[key] = filtered; changed = true; }
  }
  if (changed) {
    saveConfig({ ...cfg, roster_layout: layout });
    log('Роли рангов и общая роль определены по названиям.');
  }
}
export async function resources(refresh = false) {
  const guild = targetGuild(config().guild_id);
  if (!refresh && resourceCache?.guild === guild.id && Date.now() - resourceCache.at < 60000) return resourceCache.data;
  if (!resourcePending) resourcePending = Promise.all([guild.channels.fetch(), guild.roles.fetch()])
    .then(([channels, roles]) => ({
    guild: { id: guild.id, name: guild.name },
    channels: [...channels.values()].filter(Boolean).map(c => ({ id: c.id, name: c.name, type: c.type, parent: c.parentId })),
    roles: [...roles.values()].filter(Boolean).filter(r => r.id !== guild.id).map(r => ({ id: r.id, name: r.name }))
  })).then(data => { resourceCache = { guild: guild.id, at: Date.now(), data }; return data; })
    .finally(() => { resourcePending = null; });
  return resourcePending;
}
export async function publishForms(guildId, channelId) {
  const cfg = config();
  const guild = targetGuild(guildId || cfg.guild_id);
  const channel = await guild.channels.fetch(channelId || cfg.application_channel);
  if (channel?.type !== ChannelType.GuildText) throw new Error('Выбери текстовый канал.');
  if (!cfg.forms.length) throw new Error('Добавь хотя бы одну форму.');
  const embed = new EmbedBuilder().setColor(0x7861e9).setTitle(cfg.panel_title).setDescription(cfg.panel_description);
  const payload = { embeds: [embed], components: [formPanel(cfg.forms)], allowedMentions: { parse: [] } };
  const previous = one('SELECT message FROM published_panels WHERE channel=?', channel.id);
  let message;
  if (previous) {
    try { message = await channel.messages.fetch(previous.message); }
    catch (error) { if (error.code !== 10008) throw error; }
  }
  if (message) await message.edit(payload);
  else {
    message = await channel.send(payload);
    run('INSERT OR REPLACE INTO published_panels (channel,message) VALUES (?,?)', channel.id, message.id);
  }
  return channel.id;
}
export async function createLobby(name, parentId) {
  const guild = targetGuild(config().guild_id);
  if (parentId) {
    const parent = await guild.channels.fetch(parentId);
    if (parent?.type !== ChannelType.GuildCategory) throw new Error('Категория не найдена.');
  }
  const channel = await guild.channels.create({ name, type: ChannelType.GuildVoice, parent: parentId || undefined });
  return { id: channel.id, name: channel.name };
}
export async function startBot() {
  resourceCache = null;
  if (client) return;
  const secret = token();
  if (!secret) throw new Error('Укажи DISCORD_TOKEN.');
  const cfg = config();
  const current = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    partials: [Partials.Message, Partials.Channel] });
  client = current;
  const gen = ++generation;
  current.once(Events.ClientReady, async ready => {
    if (gen !== generation) return;
    setAuditGuild(cfg.guild_id ? ready.guilds.cache.get(cfg.guild_id) : ready.guilds.cache.first());
    clearInterval(opponentCleanup);
    try { pruneOpponents(); } catch (error) { log('Очистка списка кланов: ' + error.message); }
    opponentCleanup = setInterval(() => {
      try { pruneOpponents(); } catch (error) { log('Очистка списка кланов: ' + error.message); }
    }, 60 * 60 * 1000);
    opponentCleanup.unref();
    log('Бот подключён: ' + ready.user.tag);
    try { initializeRankRoles(cfg.guild_id ? ready.guilds.cache.get(cfg.guild_id) : ready.guilds.cache.first()); }
    catch (error) { log('Настройка ролей: ' + error.message); }
    scheduleClanRoleSync();
    rosterChanged();
    try {
      const command = new SlashCommandBuilder().setName('setup').setDescription('Опубликовать формы и настроить войсы')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addChannelOption(o => o.setName('lobby').setDescription('Канал входа').addChannelTypes(ChannelType.GuildVoice));
      const add = new SlashCommandBuilder().setName('clan-add').setDescription('Добавить человека в состав')
        .setDMPermission(false)
        .addUserOption(o => o.setName('участник').setDescription('Пользователь Discord').setRequired(true))
        .addStringOption(o => o.setName('тип').setDescription('Тип участника').setRequired(true)
          .addChoices({ name: 'Участник', value: 'member' }, { name: 'Софтёр', value: 'software' }))
        .addStringOption(o => o.setName('имя').setDescription('Имя').setRequired(true).setMaxLength(80))
        .addStringOption(o => o.setName('ник').setDescription('Игровой ник').setMaxLength(80))
        .addStringOption(o => o.setName('uid').setDescription('Игровой UID').setMaxLength(80));
      const rest = new REST({ version: '10' }).setToken(secret);
      const route = cfg.guild_id ? Routes.applicationGuildCommands(ready.user.id, cfg.guild_id) : Routes.applicationCommands(ready.user.id);
      await rest.put(route, { body: [command, add, ...conflictCommands()].map(c => c.toJSON()) });
      log('Команды /setup, /clan-add, /конфликты и /часовой-пояс зарегистрированы.');
      for (const row of all('SELECT channel,guild,owner FROM voices')) {
        const guild = ready.guilds.cache.get(row.guild);
        if (!guild) continue;
        const ch = guild.channels.cache.get(row.channel);
        if (!ch) {
          run('DELETE FROM voices WHERE channel=?', row.channel);
          forgetVoicePanel(row.channel);
        }
        else if (!ch.members.size) {
          await ch.delete('Пустой временный войс').then(() => {
            run('DELETE FROM voices WHERE channel=?', row.channel);
            forgetVoicePanel(row.channel);
          })
            .catch(error => log(error.message));
        }
        else await upgradeVoiceChannel(ch, row.owner).catch(error => log('Права войса: ' + error.message));
      }
    } catch (error) { log('Ошибка настройки Discord: ' + error.message); }
  });
  current.on(Events.InteractionCreate, async i => {
    if (!i.guild || (cfg.guild_id && i.guildId !== cfg.guild_id)) return;
    try {
      if (i.isAutocomplete()) {
        await conflictAutocomplete(i).catch(error => { log('Автодополнение: ' + error.message); return i.respond([]).catch(() => {}); });
        return;
      }
      const live = config();
      if (i.isChatInputCommand() && ['конфликты', 'часовой-пояс'].includes(i.commandName)) await handleConflictCommand(i);
      else if ((i.isButton() || i.isStringSelectMenu()) && i.customId.startsWith('opstats:')) await handleStatsInteraction(i);
      else if ((i.isButton() || i.isModalSubmit()) && i.customId.startsWith('business:')) await resolveBusiness(i);
      else if (i.isChatInputCommand() && i.commandName === 'setup') await setup(i, live);
      else if (i.isChatInputCommand() && i.commandName === 'clan-add') await addClanMember(i, live);
      else if (i.isButton() && i.customId.startsWith('clanmanage:')) await rosterButton(i);
      else if (i.isModalSubmit() && i.customId.startsWith('clanmanageform:')) await rosterButtonSubmit(i, live);
      else if ((i.isStringSelectMenu() && i.customId.startsWith('claneditpick:')) ||
        (i.isModalSubmit() && i.customId.startsWith('claneditform:'))) await editRosterField(i, live);
      else if (i.isButton() && i.customId.startsWith('form:')) {
        const form = live.forms.find(f => f.id === i.customId.slice(5));
        if (!form) await i.reply({ content: 'Форма больше недоступна.', ephemeral: true });
        else await i.showModal(formModal(form));
      }
      else if (i.isModalSubmit() && i.customId.startsWith('formsubmit:')) {
        const form = live.forms.find(f => f.id === i.customId.slice(11));
        if (!form) await i.reply({ content: 'Форма больше недоступна.', ephemeral: true });
        else await submitForm(i, form, reviewButtons());
      }
      else if (i.isButton() && i.customId.startsWith('vc:')) await voiceControl(i);
      else if ((i.isStringSelectMenu() || i.isUserSelectMenu()) && i.customId.startsWith('vc:')) await voiceControlSelect(i);
      else if (i.isModalSubmit() && i.customId.startsWith('vcform:')) await voiceControlSubmit(i);
      else if (i.isButton() && ['clan:player', 'clan:software'].includes(i.customId)) {
        await i.showModal(modal(i.customId.split(':')[1]));
      } else if (i.isModalSubmit() && ['apply:player', 'apply:software'].includes(i.customId)) {
        await submit(i, i.customId.split(':')[1], cfg);
      } else if (i.isButton() && ['clan:approve', 'clan:reject'].includes(i.customId)) {
        await review(i, i.customId === 'clan:approve' ? 'approved' : 'rejected', live);
      }
    } catch (error) {
      log('Ошибка взаимодействия: ' + error.message);
      const reply = { content: error instanceof VoiceControlError ? error.message : 'Ошибка. Проверь журнал и права бота.', ephemeral: true };
      if (i.deferred) await i.editReply({ content: reply.content }).catch(() => {});
      else if (!i.replied) await i.reply(reply).catch(() => {});
    }
  });
  current.on(Events.MessageCreate, message => {
    try { handleConflict(message, log); } catch (error) { log('Конфликт: ' + error.message); }
  });
  current.on(Events.MessageUpdate, async (_before, after) => {
    if (!after.guild || after.channelId !== config().conflict_settings.channel) return;
    try { handleConflict(after.partial ? await after.fetch() : after, log); }
    catch (error) { log('Изменение конфликта: ' + error.message); }
  });
  current.on(Events.VoiceStateUpdate, (before, after) => {
    const id = after.guild.id;
    const next = (voiceQueues.get(id) || Promise.resolve())
      .then(() => voiceUpdate(before, after, cfg)).catch(error => log('Ошибка войса: ' + error.message));
    voiceQueues.set(id, next);
    next.finally(() => { if (voiceQueues.get(id) === next) voiceQueues.delete(id); });
  });
  current.on(Events.GuildMemberUpdate, (before, after) => {
    if (cfg.guild_id && after.guild.id !== cfg.guild_id) return;
    const oldRoles = [...before.roles.cache.keys()].sort().join(',');
    const newRoles = [...after.roles.cache.keys()].sort().join(',');
    if (oldRoles !== newRoles) {
      try {
        const managed = clanManagedRoles(config());
        const changes = managed.filter(id => before.roles.cache.has(id) !== after.roles.cache.has(id));
        if (changes.length) auditEvent(after.guild.id, 'Роли клана изменены', 'Участник ' + after.id +
          ' · роли ' + changes.join(', '), 'Discord');
        discordRolesChanged(before, after);
      } catch (error) { log('Ошибка обновления ролей: ' + error.message); }
    }
  });
  for (const [event, joined] of [[Events.GuildMemberAdd, true], [Events.GuildMemberRemove, false]]) {
    current.on(event, member => {
      if (cfg.guild_id && member.guild.id !== cfg.guild_id) return;
      try { memberPresenceChanged(member.guild.id, member.id, joined); }
      catch (error) { log('Состав: ' + error.message); }
    });
  }
  for (const event of [Events.GuildRoleCreate, Events.GuildRoleUpdate, Events.GuildRoleDelete,
    Events.ChannelCreate, Events.ChannelUpdate, Events.ChannelDelete]) {
    current.on(event, () => { resourceCache = null; });
  }
  current.on(Events.Error, error => log('Discord: ' + error.message));
  try { await current.login(secret); }
  catch (error) {
    if (client === current) client = null;
    clearAuditGuild();
    current.destroy();
    log('Ошибка входа: ' + error.message);
    throw new Error('Не удалось подключиться к Discord. Проверь токен и журнал.');
  }
}
export async function stopBot() {
  ++generation;
  clearInterval(opponentCleanup);
  const current = client;
  client = null;
  clearAuditGuild();
  if (current) { await current.destroy(); await stopConflictWorker(); log('Бот остановлен.'); }
}
