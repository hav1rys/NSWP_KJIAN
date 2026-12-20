import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder,
  TextInputStyle, EmbedBuilder, ChannelType, PermissionFlagsBits, escapeMarkdown
} from 'discord.js';
import { config, one, run } from './store.js';
import { submissionError, fieldError } from './checks.js';

const row = (...buttons) => new ActionRowBuilder().addComponents(...buttons);
const btn = (id, label, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const clean = value => escapeMarkdown(String(value)).replace(/@/g, '@\u200b');
export function formPanel(forms) {
  return row(...forms.map(f => btn('form:' + f.id, f.label, ButtonStyle.Primary)));
}
export function formModal(form) {
  const modal = new ModalBuilder().setCustomId('formsubmit:' + form.id).setTitle(form.title);
  for (const f of form.fields) {
    const input = new TextInputBuilder().setCustomId(f.id).setLabel(f.label)
      .setStyle(f.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(f.required !== false).setMaxLength(f.max_length || 500);
    if (f.placeholder) input.setPlaceholder(f.placeholder);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }
  return modal;
}
export function customEmbed(rowData, details) {
  const e = new EmbedBuilder().setColor(0x7861e9).setTitle(details.title + ' №' + rowData.id)
    .addFields({ name: 'Discord', value: `<@${rowData.user}>` });
  for (const a of JSON.parse(details.answers)) {
    e.addFields({ name: a.label, value: clean(a.value || '—').slice(0, 1024) });
  }
  return e.setFooter({ text: { pending: 'На рассмотрении', approved: 'Одобрена', rejected: 'Отклонена' }[rowData.status] });
}
export async function submitForm(i, form, reviewButtons) {
  const answers = form.fields.map(f => ({
    id: f.id, label: f.label, value: i.fields.fields.get(f.id)?.value.trim() || ''
  }));
  if (form.fields.some((f, index) => f.required !== false && !answers[index].value)) {
    return i.reply({ content: 'Заполни обязательные поля.', ephemeral: true });
  }
  for (const [index, f] of form.fields.entries()) {
    const value = answers[index].value;
    if (!value) continue;
    const error = fieldError(form.id, f.id, value);
    if (error) return i.reply({ content: `${f.label}: ${error}`, ephemeral: true });
    if (f.validation === 'number' && !/^\d+(?:[.,]\d+)?$/.test(value)) {
      return i.reply({ content: `Поле «${f.label}» должно содержать число.`, ephemeral: true });
    }
    if (f.validation === 'url') {
      try {
        if (!['http:', 'https:'].includes(new URL(value).protocol)) throw new Error();
      } catch {
        return i.reply({ content: `Поле «${f.label}» должно содержать ссылку.`, ephemeral: true });
      }
    }
  }
  await i.deferReply({ ephemeral: true });
  const cfg = config();
  const blocked = submissionError(i.guildId, i.user.id);
  if (blocked) return i.editReply(blocked);
  const channel = await i.guild.channels.fetch(cfg.review_channel || cfg.application_channel);
  if (channel?.type !== ChannelType.GuildText) throw new Error('Канал заявок недоступен');
  // Recheck after the network request to prevent duplicate submissions.
  const blockedAfterFetch = submissionError(i.guildId, i.user.id);
  if (blockedAfterFetch) return i.editReply(blockedAfterFetch);
  const answer = key => answers.find(a => a.id === key)?.value || '';
  const id = run('INSERT INTO applications (guild,user,kind,name,nick,uid,hours,frequency,screenshot) VALUES (?,?,?,?,?,?,?,?,?)',
    i.guildId, i.user.id, 'custom', answer('name') || answers[0]?.value || i.user.username,
    answer('nick') || null, answer('uid') || null, answer('hours') || '—',
    answer('frequency') || '—', answer('screenshot') || null).lastInsertRowid;
  run('INSERT INTO form_details (application,form_id,title,answers) VALUES (?,?,?,?)',
    id, form.id, form.title, JSON.stringify(answers));
  try {
    const app = one('SELECT * FROM applications WHERE id=?', id);
    const detail = one('SELECT * FROM form_details WHERE application=?', id);
    const message = await channel.send({ embeds: [customEmbed(app, detail)], components: [reviewButtons], allowedMentions: { parse: [] } });
    run('UPDATE applications SET message=? WHERE id=?', message.id, id);
  } catch (error) {
    run('DELETE FROM form_details WHERE application=?', id);
    run('DELETE FROM applications WHERE id=?', id);
    throw error;
  }
  return i.editReply(`Заявка №${id} отправлена.`);
}

export function voiceHub(channelId) {
  return config().voice_hubs.find(h => h.id === channelId);
}
export async function createPersonalVoice(member, hub) {
  const guild = member.guild;
  const name = hub.template.replaceAll('{user}', member.displayName).replaceAll('{username}', member.user.username).slice(0, 100);
  const lobby = guild.channels.cache.get(hub.id);
  const channel = await guild.channels.create({
    name: name || 'Личный канал', type: ChannelType.GuildVoice,
    parent: hub.category_id === 'none' ? undefined : hub.category_id || lobby?.parentId || undefined,
    userLimit: hub.limit || 0, reason: 'Персональный войс'
  });
  if (member.voice.channelId !== hub.id) {
    await channel.delete('Участник вышел из входного канала').catch(() => {});
    return;
  }
  run('INSERT INTO voices (channel,guild,owner) VALUES (?,?,?)', channel.id, guild.id, member.id);
  try { await member.voice.setChannel(channel); }
  catch (error) {
    await channel.delete().catch(() => {});
    run('DELETE FROM voices WHERE channel=?', channel.id);
    throw error;
  }
  if (hub.controls !== false) {
    const buttons = [
      ['rename', 'Название'], ['limit', 'Лимит'], ['lock', 'Закрыть'], ['unlock', 'Открыть'],
      ['allow', 'Разрешить вход'], ['deny', 'Запретить вход']
    ];
    const controls = buttons.map(([action, label]) => btn(`vc:${action}:${channel.id}`, label));
    await channel.send({ content: `Панель владельца <@${member.id}>. Управляй своим каналом кнопками ниже.`,
      components: [row(...controls.slice(0, 4)), row(...controls.slice(4))], allowedMentions: { users: [member.id] } });
  }
}
function owns(i, channelId) {
  const voice = one('SELECT owner,guild FROM voices WHERE channel=?', channelId);
  return voice && voice.owner === i.user.id && voice.guild === i.guildId && i.channelId === channelId;
}
export async function voiceControl(i) {
  const [, action, channelId] = i.customId.split(':');
  if (!owns(i, channelId)) return i.reply({ content: 'Управлять каналом может его владелец.', ephemeral: true });
  if (['rename', 'limit', 'allow', 'deny'].includes(action)) {
    const labels = { rename: 'Новое название', limit: 'Лимит участников от 0 до 99', allow: 'ID пользователя', deny: 'ID пользователя' };
    const modal = new ModalBuilder().setCustomId(`vcform:${action}:${channelId}`).setTitle('Настройка войса');
    modal.addComponents(row(new TextInputBuilder().setCustomId('value').setLabel(labels[action])
      .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(action === 'rename' ? 100 : 20)));
    return i.showModal(modal);
  }
  if (!['lock', 'unlock'].includes(action)) return;
  await i.deferReply({ ephemeral: true });
  const channel = await i.guild.channels.fetch(channelId);
  if (action === 'lock') {
    await channel.permissionOverwrites.edit(i.user.id, { Connect: true });
    await channel.permissionOverwrites.edit(i.guild.id, { Connect: false });
  } else await channel.permissionOverwrites.edit(i.guild.id, { Connect: null });
  return i.editReply(action === 'lock' ? 'Вход закрыт.' : 'Вход открыт согласно правам категории.');
}
export async function voiceControlSubmit(i) {
  const [, action, channelId] = i.customId.split(':');
  if (!owns(i, channelId)) return i.reply({ content: 'Недостаточно прав.', ephemeral: true });
  const value = i.fields.getTextInputValue('value').trim();
  if (!value) return i.reply({ content: 'Введи значение.', ephemeral: true });
  await i.deferReply({ ephemeral: true });
  const channel = await i.guild.channels.fetch(channelId);
  if (action === 'rename') await channel.setName(value);
  else if (action === 'limit') {
    if (!/^\d{1,2}$/.test(value) || Number(value) > 99) return i.editReply('Укажи число от 0 до 99.');
    await channel.setUserLimit(Number(value));
  } else if (['allow', 'deny'].includes(action)) {
    if (!/^\d{17,20}$/.test(value)) return i.editReply('Укажи ID пользователя.');
    const member = await i.guild.members.fetch(value).catch(() => null);
    if (!member || member.id === i.user.id) return i.editReply('Пользователь не найден или это владелец.');
    await channel.permissionOverwrites.edit(member.id, { Connect: action === 'allow' });
  } else return i.editReply('Неизвестное действие.');
  return i.editReply('Настройки канала сохранены.');
}
