import { PermissionFlagsBits } from 'discord.js';
import { config, one } from './store.js';

export function checksConfig() {
  const c = config();
  return {
    review_roles: [], reviewer_users: [], configurator_roles: [], configurator_users: [],
    allow_manage_guild: true, block_pending: true, rejection_cooldown_hours: 0, field_rules: {},
    ...c.checks
  };
}
export function canReview(i) {
  const c = checksConfig(), legacy = config().reviewer_role;
  return (c.allow_manage_guild && i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) ||
    c.reviewer_users.includes(i.user.id) ||
    [...c.review_roles, legacy].filter(Boolean).some(id => i.member?.roles?.cache?.has(id));
}
export function canConfigure(userId, roles) {
  const c = checksConfig();
  return c.configurator_users.includes(userId) || c.configurator_roles.some(id => roles.includes(id));
}
export function submissionError(guild, user) {
  const c = checksConfig();
  if (c.block_pending && one("SELECT id FROM applications WHERE guild=? AND user=? AND status='pending'", guild, user)) {
    return 'У тебя уже есть заявка на рассмотрении.';
  }
  if (c.rejection_cooldown_hours > 0) {
    const last = one("SELECT reviewed_at FROM review_events WHERE guild=? AND user=? AND status='rejected' ORDER BY reviewed_at DESC LIMIT 1", guild, user);
    if (last && Date.now() - Number(last.reviewed_at) < c.rejection_cooldown_hours * 3600000) {
      return 'После отказа ещё не закончился срок ожидания новой заявки.';
    }
  }
  return '';
}
export function fieldError(formId, fieldId, value) {
  const rule = checksConfig().field_rules[`${formId}:${fieldId}`];
  if (!rule || !value) return '';
  if (rule.min !== undefined || rule.max !== undefined) {
    const n = Number(value.replace(',', '.'));
    if (!/^\d+(?:[.,]\d+)?$/.test(value) || !Number.isFinite(n)) return 'Укажи число.';
    if (rule.min !== undefined && n < rule.min) return `Минимум ${rule.min}.`;
    if (rule.max !== undefined && n > rule.max) return `Максимум ${rule.max}.`;
  }
  if (rule.domains?.length) {
    try {
      const url = new URL(value), host = url.hostname.toLowerCase();
      if (!['http:', 'https:'].includes(url.protocol) || !rule.domains.some(d => host === d || host.endsWith('.' + d))) throw new Error();
    } catch { return 'Ссылка должна вести на разрешённый сайт.'; }
  }
  return '';
}
