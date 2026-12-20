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
