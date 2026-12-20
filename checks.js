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
  const cfg = config(), c = checksConfig();
  return [...c.review_roles, cfg.reviewer_role, ...(cfg.roster_layout?.leader_roles || []),
    ...(cfg.roster_layout?.officer_roles || [])].filter(Boolean).some(id => i.member?.roles?.cache?.has(id));
}
export function canManageClan(i) {
  const l = config().roster_layout || {};
  return [...(l.leader_roles || []), ...(l.officer_roles || [])].some(id => i.member?.roles?.cache?.has(id));
}
export function normalizeRule(r = {}) {
  const rule = {};
  for (const key of ['min', 'max']) {
    if (r[key] !== undefined && r[key] !== '') {
      if (typeof r[key] !== 'number' || !Number.isFinite(r[key]) || r[key] < 0 || r[key] > 1e9) {
        throw new Error('Некорректная граница числа.');
      }
      rule[key] = r[key];
    }
  }
  if (rule.min !== undefined && rule.max !== undefined && rule.min > rule.max) throw new Error('Минимум больше максимума.');
  if (r.domains?.length) {
    if (!Array.isArray(r.domains) || r.domains.length > 20 || r.domains.some(x =>
      typeof x !== 'string' || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(x) || x.length > 253)) {
      throw new Error('Укажи домены без https:// и пути.');
    }
    if (rule.min !== undefined || rule.max !== undefined) throw new Error('Выбери числа или домены.');
    rule.domains = r.domains.map(x => x.toLowerCase());
  }
  return rule;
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
