import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ModalBuilder,
  TextInputBuilder, TextInputStyle, StringSelectMenuBuilder, UserSelectMenuBuilder,
  PermissionFlagsBits
} from 'discord.js';
import { one, all, run } from './store.js';
export class VoiceControlError extends Error {}

const row = (...items) => new ActionRowBuilder().addComponents(...items);
const button = (id, label, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const channelFlags = [
  'CreateInstantInvite', 'ManageChannels', 'AddReactions', 'PrioritySpeaker', 'Stream',
  'ViewChannel', 'SendMessages', 'SendTTSMessages', 'ManageMessages', 'EmbedLinks',
  'AttachFiles', 'ReadMessageHistory', 'MentionEveryone', 'UseExternalEmojis',
  'Connect', 'Speak', 'MuteMembers', 'DeafenMembers', 'MoveMembers', 'UseVAD',
  'ManageRoles', 'ManageWebhooks', 'UseApplicationCommands', 'ManageEvents',
  'ManageThreads', 'CreatePublicThreads', 'CreatePrivateThreads', 'UseExternalStickers',
  'SendMessagesInThreads', 'UseEmbeddedActivities', 'StartEmbeddedActivities',
  'UseSoundboard', 'UseExternalSounds', 'SendVoiceMessages', 'SendPolls',
  'UseExternalApps', 'SetVoiceChannelStatus', 'PinMessages', 'BypassSlowmode'
];
function ownerPermissions(channel, me) {
  const permissions = channel.permissionsFor(me);
  return channelFlags.filter(name => PermissionFlagsBits[name] && permissions?.has(PermissionFlagsBits[name]));
}
async function grantOwner(channel, owner) {
  const me = channel.guild.members.me;
  const permissions = channel.permissionsFor(me);
  if (!permissions?.has([PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.MoveMembers])) throw new Error('Боту нужны права управления каналами, правами и перемещения участников.');
  await channel.permissionOverwrites.edit(owner, Object.fromEntries(
    ownerPermissions(channel, me).map(name => [name, true])
  ), { reason: 'Права владельца личного войса' });
}
export async function upgradeVoiceChannel(channel, owner) {
  const member = await channel.guild.members.fetch(owner);
  await grantOwner(channel, member);
  if (!state(channel)?.message) {
    const messages = await channel.messages.fetch({ limit: 50 });
    const old = messages.find(m => m.author.id === channel.client.user.id && m.content.startsWith('Панель владельца'));
    if (!old) return;
    run('INSERT INTO voice_panels (channel,message) VALUES (?,?) ON CONFLICT(channel) DO UPDATE SET message=excluded.message',
      channel.id, old.id);
  }
  await refreshVoicePanel(channel);
}
function state(channel) {
  return one('SELECT * FROM voice_panels WHERE channel=?', channel.id);
}
function locked(channel) {
  return Boolean(state(channel)?.lock_state) ||
    Boolean(channel.permissionOverwrites.cache.get(channel.guild.id)?.deny.has(PermissionFlagsBits.Connect, false));
}
function panel(channel, owner) {
  const id = action => 'vc:' + action + ':' + channel.id;
  const isLocked = locked(channel);
  return {
    content: 'Панель владельца <@' + owner + '> · Вход ' + (isLocked ? 'закрыт' : 'открыт'),
    allowedMentions: { parse: [] },
    components: [
      row(button(id('rename'), 'Название'), button(id('limit'), 'Лимит'),
        button(id(isLocked ? 'unlock' : 'lock'), isLocked ? 'Открыть' : 'Закрыть',
          isLocked ? ButtonStyle.Success : ButtonStyle.Danger),
        button(id('members') + ':0', 'Участники', ButtonStyle.Primary),
        button(id('access'), 'Доступ')),
      row(button(id('bans') + ':0', 'Блокировки'), button(id('refresh'), 'Обновить'))
    ]
  };
}
export async function refreshVoicePanel(channel) {
  const voice = one('SELECT owner FROM voices WHERE channel=?', channel.id);
  if (!voice || !channel.isVoiceBased()) return;
  const saved = state(channel);
  const payload = panel(channel, voice.owner);
  if (saved?.message) {
    try { await (await channel.messages.fetch(saved.message)).edit(payload); return; }
    catch (error) { if (error.code !== 10008) throw error; }
  }
  const message = await channel.send(payload);
  run('INSERT INTO voice_panels (channel,message) VALUES (?,?) ON CONFLICT(channel) DO UPDATE SET message=excluded.message',
    channel.id, message.id);
}
export function forgetVoicePanel(id) {
  run('DELETE FROM voice_panels WHERE channel=?', id);
  run('DELETE FROM voice_bans WHERE channel=?', id);
}
export async function createPersonalVoice(member, hub) {
  const guild = member.guild;
  const name = hub.template.replaceAll('{user}', member.displayName)
    .replaceAll('{username}', member.user.username).slice(0, 100);
  const lobby = guild.channels.cache.get(hub.id);
  const channel = await guild.channels.create({
    name: name || 'Личный канал', type: ChannelType.GuildVoice,
    parent: hub.category_id === 'none' ? undefined : hub.category_id || lobby?.parentId || undefined,
    userLimit: hub.limit || 0, reason: 'Персональный войс'
  });
  try {
    if (member.voice.channelId !== hub.id) { await channel.delete(); return; }
    await grantOwner(channel, member);
    run('INSERT INTO voices (channel,guild,owner) VALUES (?,?,?)', channel.id, guild.id, member.id);
    await member.voice.setChannel(channel);
  } catch (error) {
    await channel.delete().catch(() => {});
    run('DELETE FROM voices WHERE channel=?', channel.id);
    throw error;
  }
  if (hub.controls !== false) await refreshVoicePanel(channel);
}
function owns(i, channelId) {
  const voice = one('SELECT owner,guild FROM voices WHERE channel=?', channelId);
  return voice && voice.owner === i.user.id && voice.guild === i.guildId && i.channelId === channelId;
}
function bitValue(overwrite, flag) {
  if (overwrite?.allow.has(flag, false)) return true;
  if (overwrite?.deny.has(flag, false)) return false;
  return null;
}
async function setLock(channel, lock) {
  const saved = state(channel);
  if (lock) {
    if (saved?.lock_state) return;
    const overwrites = [...channel.permissionOverwrites.cache.values()].filter(o =>
      o.id === channel.guild.id || (o.type === 0 && o.allow.has(PermissionFlagsBits.Connect, false)));
    if (!overwrites.some(o => o.id === channel.guild.id)) overwrites.push({ id: channel.guild.id });
    const previous = overwrites.map(o => ({ id: o.id, connect: bitValue(o, PermissionFlagsBits.Connect) }));
    run('INSERT INTO voice_panels (channel,lock_state) VALUES (?,?) ON CONFLICT(channel) DO UPDATE SET lock_state=excluded.lock_state',
      channel.id, JSON.stringify(previous));
    for (const o of previous) await channel.permissionOverwrites.edit(o.id, { Connect: o.id === channel.guild.id ? false : null });
  } else {
    const previous = saved?.lock_state ? JSON.parse(saved.lock_state) : [{ id: channel.guild.id, connect: null }];
    for (const o of previous) await channel.permissionOverwrites.edit(o.id, { Connect: o.connect });
    run('UPDATE voice_panels SET lock_state=NULL WHERE channel=?', channel.id);
  }
}
function listMenu(channel, action, page) {
  const bans = action === 'bans';
  const entries = bans
    ? all('SELECT user FROM voice_bans WHERE channel=?', channel.id).map(r => ({
      id: r.user, name: channel.guild.members.cache.get(r.user)?.displayName || r.user
    }))
    : [...channel.members.values()].map(m => ({ id: m.id, name: m.displayName }));
  const pages = Math.max(1, Math.ceil(entries.length / 25));
  page = Math.max(0, Math.min(page, pages - 1));
  const components = [];
  if (entries.length) {
    const select = new StringSelectMenuBuilder().setCustomId('vc:pick-' + action + ':' + channel.id)
      .setPlaceholder(bans ? 'Выбери блокировку' : 'Выбери участника')
      .addOptions(entries.slice(page * 25, page * 25 + 25).map(e => ({
        label: e.name.slice(0, 100) || e.id, value: e.id
      })));
    components.push(row(select));
  }
  if (pages > 1) components.push(row(
    button('vc:' + action + ':' + channel.id + ':' + (page - 1), 'Назад').setDisabled(page === 0),
    button('vc:' + action + ':' + channel.id + ':' + (page + 1), 'Далее').setDisabled(page === pages - 1)
  ));
  return { content: (entries.length ? (bans ? 'Заблокированные' : 'Участники войса') : 'Список пуст') +
    ' · ' + (page + 1) + '/' + pages, components };
}
function actions(channelId, userId) {
  const id = action => 'vc:' + action + ':' + channelId + ':' + userId;
  return { content: 'Управление <@' + userId + '>', allowedMentions: { parse: [] }, components: [
    row(button(id('kick'), 'Отключить', ButtonStyle.Danger), button(id('ban'), 'Заблокировать', ButtonStyle.Danger),
      button(id('allow'), 'Разрешить вход', ButtonStyle.Success), button(id('deny'), 'Запретить вход'))
  ] };
}
async function changeAccess(i, channel, action, userId) {
  if (userId === i.user.id || userId === i.client.user.id) throw new VoiceControlError('Нельзя изменить доступ владельца или бота.');
  const member = await i.guild.members.fetch(userId);
  if (action === 'kick') {
    if (member.voice.channelId !== channel.id) throw new VoiceControlError('Участник уже вышел из войса.');
    await member.voice.disconnect('Отключён владельцем войса');
    return 'Участник отключён.';
  }
  const ban = one('SELECT previous FROM voice_bans WHERE channel=? AND user=?', channel.id, userId);
  if (action === 'ban') {
    if (member.permissions.has(PermissionFlagsBits.Administrator)) {
      throw new VoiceControlError('У администратора сервера запрет канала не действует.');
    }
    const overwrite = channel.permissionOverwrites.cache.get(userId);
    const previous = { ViewChannel: bitValue(overwrite, PermissionFlagsBits.ViewChannel),
      Connect: bitValue(overwrite, PermissionFlagsBits.Connect) };
    await channel.permissionOverwrites.edit(member.id, { ViewChannel: false, Connect: false });
    if (!ban) {
      run('INSERT INTO voice_bans (channel,user,previous) VALUES (?,?,?)', channel.id, userId, JSON.stringify(previous));
    }
    if (member.voice.channelId === channel.id) await member.voice.disconnect('Заблокирован владельцем войса');
    return 'Участник заблокирован в этом канале.';
  }
  if (action === 'unban') {
    if (!ban) throw new VoiceControlError('Блокировка не найдена.');
    await channel.permissionOverwrites.edit(member.id, JSON.parse(ban.previous));
    run('DELETE FROM voice_bans WHERE channel=? AND user=?', channel.id, userId);
    return 'Блокировка снята.';
  }
  if (!['allow', 'deny'].includes(action)) throw new VoiceControlError('Неизвестное действие.');
  if (ban) throw new VoiceControlError('Сначала сними блокировку в списке блокировок.');
  await channel.permissionOverwrites.edit(member.id, { Connect: action === 'allow' });
  return action === 'allow' ? 'Вход разрешён.' : 'Вход запрещён.';
}
export async function voiceControl(i) {
  const [, action, channelId, arg] = i.customId.split(':');
  if (!owns(i, channelId)) return i.reply({ content: 'Управлять каналом может его владелец.', ephemeral: true });
  const channel = await i.guild.channels.fetch(channelId);
  if (['rename', 'limit'].includes(action)) {
    const modal = new ModalBuilder().setCustomId('vcform:' + action + ':' + channelId).setTitle('Настройка войса');
    modal.addComponents(row(new TextInputBuilder().setCustomId('value')
      .setLabel(action === 'rename' ? 'Новое название' : 'Лимит от 0 до 99')
      .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(action === 'rename' ? 100 : 2)));
    return i.showModal(modal);
  }
  if (['members', 'bans'].includes(action)) return i.reply({ ...listMenu(channel, action, Number(arg) || 0), ephemeral: true });
  if (action === 'access') {
    const select = new UserSelectMenuBuilder().setCustomId('vc:pick-access:' + channelId)
      .setPlaceholder('Выбери пользователя для настройки доступа').setMinValues(1).setMaxValues(1);
    return i.reply({ content: 'Выбери пользователя сервера.', components: [row(select)], ephemeral: true });
  }
  if (['pick-action', 'pick-access'].includes(action)) return;
  if (['lock', 'unlock', 'refresh'].includes(action)) {
    await i.deferReply({ ephemeral: true });
    if (action !== 'refresh') await setLock(channel, action === 'lock');
    await refreshVoicePanel(channel);
    return i.editReply('Панель обновлена.');
  }
  if (['kick', 'ban', 'allow', 'deny', 'unban'].includes(action) && /^\d{17,20}$/.test(arg || '')) {
    await i.deferReply({ ephemeral: true });
    return i.editReply(await changeAccess(i, channel, action, arg));
  }
}
export async function voiceControlSelect(i) {
  const [, action, channelId] = i.customId.split(':');
  if (!owns(i, channelId)) return i.reply({ content: 'Недостаточно прав.', ephemeral: true });
  const channel = await i.guild.channels.fetch(channelId), id = i.values[0];
  if (action === 'pick-bans') return i.reply({ content: 'Снять блокировку с ' + id + '?',
    components: [row(button('vc:unban:' + channelId + ':' + id, 'Снять блокировку', ButtonStyle.Success))], ephemeral: true });
  if (['pick-members', 'pick-access'].includes(action)) return i.reply({ ...actions(channelId, id), ephemeral: true });
}
export async function voiceControlSubmit(i) {
  const [, action, channelId] = i.customId.split(':');
  if (!owns(i, channelId)) return i.reply({ content: 'Недостаточно прав.', ephemeral: true });
  const value = i.fields.getTextInputValue('value').trim();
  await i.deferReply({ ephemeral: true });
  const channel = await i.guild.channels.fetch(channelId);
  if (action === 'rename' && value) await channel.setName(value);
  else if (action === 'limit' && /^\d{1,2}$/.test(value)) await channel.setUserLimit(Number(value));
  else return i.editReply('Некорректное значение.');
  return i.editReply('Настройки канала сохранены.');
}
