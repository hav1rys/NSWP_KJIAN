import express from 'express';
import session from 'express-session';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { root, dataDir, config, saveConfig, token, saveToken } from './store.js';
import { panelSessionSecret, createPanelSessionStore } from './panel-sessions.js';
import { startBot, stopBot, botStatus, getLog, log, resources, publishForms, createLobby, targetGuild } from './bot.js';
import { businesses, setBusiness, removeBusiness, publishBusinessSummary, catalog, saveCatalogCities } from './business-ledger.js';
import { auditEvent, auditRows, lossRows, publishLossReport } from './clan-audit.js';
import { currentWipe, newWipe, statsRows, groupOpponents, summarize, publishOpponentReport } from './opponent-stats.js';
import { businessKey, businessTier, businessCategories } from './business-values.js';
import { checksConfig, normalizeRule } from './checks.js';
import { rosterWithRoles, rosterOptions, searchMembers, memberProfile, saveMember, importMembers, removeRoster, excludeMember,
  clearRoster, restoreRoster, hasRosterBackup, onRosterChanged, onRosterLiveChange } from './roster.js';
import { layout, saveLayout, renderLayout, publishLayout, scheduleLayoutUpdate } from './roster-layout.js';
import { DISCORD_ADMIN_ID, discordAuthConfig, newDiscordAuthorization, validDiscordState, discordIdentity } from './discord-auth.js';
onRosterChanged(scheduleLayoutUpdate);


const hosted = !!process.env.PORT || process.env.PANEL_HOSTED === '1';
const port = Number(process.env.PORT || (hosted ? 3000 : 8765));
const password = process.env.PANEL_PASSWORD || '';
const discordOAuth = discordAuthConfig();
const discordRequested = ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_REDIRECT_URI']
  .some(key => Boolean(process.env[key]?.trim()));
if (hosted && !discordRequested && password.length < 12) {
  console.error('Укажи PANEL_PASSWORD минимум из 12 символов для размещения на хостинге.');
  process.exit(1);
}
const accessKey = randomBytes(32).toString('hex');
const equal = (a, b) => {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && timingSafeEqual(x, y);
};
const app = express();
app.disable('x-powered-by');
if (hosted) app.set('trust proxy', 1);
app.use((req, res, next) => {
  if (!hosted && ![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return res.sendStatus(403);
  // Bothost terminates HTTPS at its reverse proxy. The hosted panel is
  // published over HTTPS even when the internal connection uses HTTP.
  if (hosted) req.headers['x-forwarded-proto'] = 'https';
  res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
  next();
});
app.use(express.urlencoded({ extended: false, limit: '4kb' }));
app.use(express.json({ limit: '16kb' }));
app.use(session({
  name: 'clan.sid', secret: panelSessionSecret(dataDir), store: createPanelSessionStore(session.Store, dataDir),
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, secure: hosted, sameSite: 'lax', maxAge: 8 * 60 * 60 * 1000 }
}));
function completeLogin(req, res, discordId = null) {
  req.session.regenerate(error => {
    if (error) return res.sendStatus(500);
    req.session.auth = true;
    if (discordId) req.session.discordId = discordId;
    req.session.csrf = randomBytes(32).toString('hex');
    req.session.save(saveError => {
      if (saveError) return res.sendStatus(500);
      res.redirect('/');
    });
  });
}
app.get('/health', (_req, res) => res.json({ ok: true }));
app.use('/static', express.static(resolve(root, 'static')));
const attempts = new Map();
const loginHtml = readFileSync(resolve(root, 'templates/login.html'), 'utf8')
  .replaceAll("{{ url_for('static', filename='panel.css') }}", '/static/panel.css')
  .replaceAll("{{ url_for('login') }}", '/login');
function renderLogin(error = '') {
  const methods = discordRequested
    ? discordOAuth
      ? '<a class="discord-login primary" href="/auth/discord">Войти через Discord</a>'
      : '<p class="login-error">Заполни DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET и DISCORD_REDIRECT_URI в настройках хостинга.</p>'
    : hosted
      ? '<form method="post" action="/login"><label>Пароль<input type="password" name="password" required autocomplete="current-password"></label><button class="primary" type="submit">Войти</button></form>'
      : '<p class="hint">Открой ссылку входа из консоли приложения.</p>';
  return loginHtml.replace('{{ login_methods }}', methods)
    .replace('{{ login_error }}', error ? '<p class="login-error">' + error + '</p>' : '');
}
app.get('/login', (req, res) => {
  if (!hosted && req.query.key) {
    if (!equal(req.query.key, accessKey)) return res.sendStatus(403);
    return completeLogin(req, res);
  }
  const errors = {
    denied: 'Доступ разрешён только владельцу панели.',
    expired: 'Попытка входа устарела. Попробуй снова.',
    failed: 'Не удалось войти через Discord. Попробуй снова.'
  };
  res.type('html').send(renderLogin(typeof req.query.error === 'string' && Object.hasOwn(errors, req.query.error)
    ? errors[req.query.error] : ''));
});
app.post('/login', (req, res) => {
  if (!hosted || discordRequested) return res.sendStatus(403);
  const key = req.ip, now = Date.now();
  const recent = (attempts.get(key) || []).filter(t => now - t < 60000);
  if (recent.length >= 10) return res.status(429).send('Слишком много попыток. Попробуй через минуту.');
  if (!equal(req.body?.password, password)) {
    attempts.set(key, [...recent, now]);
    return res.status(401).type('html').send(renderLogin('Неверный пароль.'));
  }
  attempts.delete(key);
  completeLogin(req, res);
});
app.get('/auth/discord', (req, res) => {
  if (!discordOAuth) return res.sendStatus(404);
  const attempt = newDiscordAuthorization(discordOAuth);
  req.session.discordAttempt = { state: attempt.state, verifier: attempt.verifier, created: attempt.created };
  req.session.save(error => error ? res.sendStatus(500) : res.redirect(attempt.url));
});
app.get('/auth/discord/callback', async (req, res) => {
  if (!discordOAuth) return res.sendStatus(404);
  const attempt = req.session.discordAttempt;
  delete req.session.discordAttempt;
  if (!validDiscordState(attempt, req.query.state)) return res.redirect('/login?error=expired');
  if (req.query.iss && req.query.iss !== 'https://discord.com') return res.redirect('/login?error=failed');
  if (typeof req.query.code !== 'string' || !req.query.code || req.query.code.length > 1024) {
    return res.redirect('/login?error=failed');
  }
  try {
    const user = await discordIdentity(discordOAuth, req.query.code, attempt.verifier);
    if (user.id !== DISCORD_ADMIN_ID || user.bot) return res.redirect('/login?error=denied');
    return completeLogin(req, res, user.id);
  } catch {
    return res.redirect('/login?error=failed');
  }
});

app.use((req, res, next) => {
  if (!req.session.auth) return req.path === '/' || req.path.startsWith('/panel/')
    ? res.redirect('/login') : res.sendStatus(403);
  if (hosted && discordRequested && req.session.discordId !== DISCORD_ADMIN_ID) return res.sendStatus(403);

  if (req.method !== 'GET' && !equal(req.get('X-CSRF-Token'), req.session.csrf)) return res.sendStatus(403);
  next();
});
app.post('/logout', (req, res) => {
  req.session.destroy(error => {
    if (error) return res.sendStatus(500);
    res.clearCookie('clan.sid', { httpOnly: true, secure: hosted, sameSite: 'lax' });
    res.json({ ok: true });
  });
});
const html = readFileSync(resolve(root, 'templates/index.html'), 'utf8')
  .replaceAll("{{ url_for('static', filename='panel.css') }}", '/static/panel.css');
const pages = ['overview', 'forms', 'voices', 'roster', 'conflicts', 'businesses', 'activity', 'config', 'logs'];
app.get('/', (_req, res) => res.redirect('/panel/overview'));
app.get('/panel/:page', (req, res) => {
  const page = req.params.page;
  if (!pages.includes(page)) return res.sendStatus(404);
  const scripts = ['panel', ...(['forms', 'voices'].includes(page) ? ['editor'] : []),
    ...(page === 'roster' ? ['roster', 'layout'] : []), ...(page === 'conflicts' ? ['conflicts'] : []),
    ...(page === 'businesses' ? ['businesses'] : []), ...(page === 'activity' ? ['activity'] : [])];
  const body = html.replace(/<section id="(overview|forms|voices|roster|conflicts|businesses|activity|config|logs)" class="page"[^>]*>[\s\S]*?<\/section>/g,
    (section, id) => id === page ? section.replace(' class="page" hidden', ' class="page"') : '')
    .replace('{{ page }}', page).replace('{{ csrf }}', req.session.csrf)
    .replace('{{ page_scripts }}', scripts.map(name => '<script src="/static/' + name + '.js"></script>').join(''));
  res.type('html').send(body);
});
app.get('/api/status', (_req, res) => res.json(botStatus()));
app.get('/api/state', (_req, res) => res.json({ config: config(), ...botStatus(), token_set: !!token() }));
app.get('/api/log', (_req, res) => res.json({ log: getLog() }));
app.post('/api/config', (req, res) => {
  if (botStatus().running) return res.status(409).json({ error: 'Сначала останови бота.' });
  const result = {};
  for (const key of ['guild_id', 'application_channel', 'members_channel', 'voice_lobby']) {
    const value = String(req.body[key] || '').trim();
    if (value && (!/^\d{17,20}$/.test(value) || BigInt(value) >= 2n ** 64n)) {
      return res.status(400).json({ error: 'ID должны содержать от 17 до 20 цифр.' });
    }
    result[key] = value;
  }
  if (!result.application_channel || !result.members_channel) return res.status(400).json({ error: 'Укажи оба текстовых канала.' });
  const secret = String(req.body.token || '').trim();
  if (secret && (secret.length > 200 || /\s/.test(secret))) return res.status(400).json({ error: 'Проверь токен.' });
  if (secret) saveToken(secret);
  saveConfig({ ...config(), ...result });
  res.json({ ok: true });
});
const snowflake = value => typeof value === 'string' && /^\d{17,20}$/.test(value) && BigInt(value) < 2n ** 64n;
const idList = value => Array.isArray(value) && value.length <= 50 && value.every(snowflake);
const panelAudit = (req, action, details = '') => auditEvent(config().guild_id || undefined, action, details,
  req.session.discordId || 'Панель');
const businessRoute = fn => async (req, res) => {
  try { res.json(await fn(req)); } catch (error) { res.status(400).json({ error: error.message }); }
};
app.get('/api/activity', businessRoute(async () => {
  const guild = targetGuild(config().guild_id);
  return { settings: config().activity_settings, events: auditRows(guild.id), losses: lossRows(guild.id).slice(0, 100) };
}));
app.post('/api/activity/settings', businessRoute(async req => {
  const { audit_channel, losses_channel, opponents_channel } = req.body || {};
  if (![audit_channel, losses_channel, opponents_channel].every(snowflake)) throw new Error('Проверь ID каналов.');
  saveConfig({ ...config(), activity_settings: { audit_channel, losses_channel, opponents_channel } });
  panelAudit(req, 'Настройки журнала изменены'); return { ok: true };
}));
app.post('/api/activity/publish-losses', businessRoute(async req => {
  const guild = targetGuild(config().guild_id), message = await publishLossReport(guild);
  panelAudit(req, 'Отчёт о потерях обновлён'); return { message };
}));
app.get('/api/activity/opponents', businessRoute(async () => {
  const guild = targetGuild(config().guild_id), rows = statsRows(guild.id);
  return { wipe: currentWipe(guild.id), totals: summarize(rows),
    groups: groupOpponents(rows).map(g => ({ name: g.name, ...summarize(g.rows) })) };
}));
app.post('/api/activity/publish-opponents', businessRoute(async req => {
  const guild = targetGuild(config().guild_id), message = await publishOpponentReport(guild);
  panelAudit(req, 'Статистика кланов обновлена'); return { message };
}));
app.post('/api/activity/new-wipe', businessRoute(async req => {
  if (req.body?.confirm !== 'NEW_WIPE') throw new Error('Подтверди начало нового вайпа.');
  const guild = targetGuild(config().guild_id), wipe = newWipe(guild.id);
  panelAudit(req, 'Начат новый вайп', String(wipe.id));
  await Promise.allSettled([publishOpponentReport(guild), publishLossReport(guild)]);
  return { wipe };
}));
app.get('/api/businesses', businessRoute(async () => {
  const guild = targetGuild(config().guild_id);
  return { rows: businesses(guild.id), settings: config().business_settings, catalog: catalog() };
}));
app.post('/api/businesses/catalog', businessRoute(async req => {
  saveCatalogCities(req.body?.items); return { ok: true };
}));
app.post('/api/businesses/settings', businessRoute(async req => {
  const { channel, values, stakes } = req.body || {};
  const amounts = a => Array.isArray(a) && a.length === 3 && a.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 1000000000);
  if (!snowflake(channel) || !amounts(values) || !amounts(stakes)) throw new Error('Проверь канал и суммы.');
  saveConfig({ ...config(), business_settings: { channel, values, stakes } });
  return { ok: true };
}));
app.post('/api/businesses/set', businessRoute(async req => {
  const guild = targetGuild(config().guild_id), name = String(req.body?.name || '').trim();
  const tier = req.body?.tier || businessTier(name);
  if (!name || name.length > 70 || !businessCategories.includes(tier)) throw new Error('Проверь название и категорию.');
  const previous = String(req.body?.previous || '');
  if (previous && (previous.length > 100 || businessKey(previous) !== previous)) throw new Error('Некорректное название.');
  setBusiness(guild.id, name, tier, previous);
  panelAudit(req, 'Владение изменено', name);
  return { ok: true };
}));
app.post('/api/businesses/remove', businessRoute(async req => {
  const guild = targetGuild(config().guild_id), key = String(req.body?.key || '');
  if (!key || key.length > 100 || businessKey(key) !== key) throw new Error('Некорректное название.');
  removeBusiness(guild.id, key); panelAudit(req, 'Объект удалён из владений', key); return { ok: true };
}));
app.post('/api/businesses/publish', businessRoute(async () => {
  const guild = targetGuild(config().guild_id);
  return { message: await publishBusinessSummary(guild) };
}));
app.get('/api/conflicts', (_req, res) => res.json(config().conflict_settings));
app.post('/api/conflicts', (req, res) => {
  const d = req.body || {};
  const channel = String(d.channel || '').trim(), category = String(d.category || '').trim();
  const time_role = String(d.time_role || '').trim(), timezone = String(d.timezone || '').trim();
  const voice_template = String(d.voice_template || '').trim();
  const mention_role = String(d.mention_role || '').trim();
  const validTimes = a => Array.isArray(a) && a.length > 0 && a.length <= 48 &&
    a.every(t => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t));
  try { new Intl.DateTimeFormat('en-GB', { timeZone: timezone }).format(); }
  catch { return res.status(400).json({ error: 'Укажи корректный часовой пояс, например Europe/Moscow.' }); }
  if (typeof d.enabled !== 'boolean' || typeof d.delete_source !== 'boolean' || !snowflake(channel) ||
      (category && !snowflake(category)) || (time_role && !snowflake(time_role)) ||
      (mention_role && !snowflake(mention_role)) || !validTimes(d.business_times) || !validTimes(d.district_times) ||
      typeof d.attach_screenshot !== 'boolean' ||
      !voice_template || voice_template.length > 100 || !timezone) {
    return res.status(400).json({ error: 'Проверь ID и шаблон названия.' });
  }
  const current = config();
  saveConfig({ ...current, conflict_settings: { ...current.conflict_settings, enabled: d.enabled, channel, category, time_role,
    timezone, voice_template, delete_source: d.delete_source, mention_role,
    business_times: [...new Set(d.business_times)], district_times: [...new Set(d.district_times)],
    attach_screenshot: d.attach_screenshot, category_version: 1 } });
  res.json({ ok: true });
});
const rosterRoute = fn => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (e) { res.status(400).json({ error: e.message || 'Ошибка управления участниками.' }); }
};
app.get('/api/roster/layout', rosterRoute(async () => layout()));
app.post('/api/roster/layout', rosterRoute(async req => {
  const d = req.body || {};
  const titles = ['title', 'leader_title', 'officer_title', 'fighter_title', 'recruit_title', 'member_title', 'software_title', 'responsibility_title'];
  if (!snowflake(d.channel) || !/^#[0-9a-f]{6}$/i.test(d.color || '') ||
      titles.some(k => !shortText(d[k], 100)) || !idList(d.leader_roles) || !idList(d.officer_roles) ||
      !idList(d.software_roles ?? layout().software_roles) ||
      ['fighter_roles', 'recruit_roles', 'clan_roles'].some(k => !idList(d[k] ?? layout()[k])) ||
      !Array.isArray(d.responsibilities) || d.responsibilities.length > 30 ||
      d.responsibilities.some(r => !r || typeof r.title !== 'string' || r.title.length > 100 || !shortText(r.text, 1500))) {
    throw new Error('Проверь заголовки, канал и ответственных.');
  }
  const result = { channel: d.channel, color: d.color, leader_roles: [...new Set(d.leader_roles)],
    officer_roles: [...new Set(d.officer_roles)],
    fighter_roles: [...new Set(d.fighter_roles ?? layout().fighter_roles)],
    recruit_roles: [...new Set(d.recruit_roles ?? layout().recruit_roles)],
    clan_roles: [...new Set(d.clan_roles ?? layout().clan_roles)],
    software_roles: [...new Set(d.software_roles ?? layout().software_roles)], software_role_version: 2,
    responsibilities: d.responsibilities.map(r =>
      ({ title: r.title.trim(), text: r.text.trim() })) };
  const rankRoles = new Set([...result.leader_roles, ...result.officer_roles, ...result.fighter_roles,
    ...result.recruit_roles, ...result.software_roles]);
  if (result.clan_roles.some(id => rankRoles.has(id))) throw new Error('Общая роль клана должна отличаться от ролей рангов.');
  for (const k of titles) result[k] = d[k].trim();
  saveLayout(result); return { ok: true };
}));
app.post('/api/roster/preview', rosterRoute(async () => ({ embeds: await renderLayout() })));
app.post('/api/roster/publish', rosterRoute(async () => publishLayout()));
app.get('/api/roster/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write(': connected\n\n');
  const unsubscribe = onRosterLiveChange(() => res.write('event: roster\ndata: {}\n\n'));
  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 25000);
  req.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
});
app.get('/api/roster', rosterRoute(async req => {
  const currentLayout = layout();
  const refresh = req.query.refresh === '1';
  return { members: await rosterWithRoles(currentLayout, refresh), ...await rosterOptions(refresh), layout: currentLayout,
    has_roster_backup: hasRosterBackup() };
}));
app.post('/api/roster/clear', rosterRoute(async () => clearRoster()));
app.post('/api/roster/restore', rosterRoute(async () => restoreRoster()));
app.get('/api/roster/search', rosterRoute(async req => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2 || q.length > 100) throw new Error('Введи имя или ID участника.');
  return { members: await searchMembers(q) };
}));
app.post('/api/roster/import', rosterRoute(async req => {
  const { roles, form_id } = req.body || {};
  if (!idList(roles) || !roles.length) throw new Error('Выбери роли для импорта.');
  return importMembers(roles, form_id);
}));
app.get('/api/roster/:id', rosterRoute(async req => {
  if (!snowflake(req.params.id)) throw new Error('Некорректный ID.');
  return memberProfile(req.params.id);
}));
app.post('/api/roster/:id', rosterRoute(async req => {
  const { form_id, values, roles, sync_roles, apply_nickname } = req.body || {};
  if (!snowflake(req.params.id) || !idList(roles) || !values || typeof values !== 'object' ||
      Array.isArray(values) || Object.entries(values).some(([k, v]) =>
        !identifier(k) || typeof v !== 'string' || v.length > 1000)) throw new Error('Проверь данные участника.');
  await saveMember(req.params.id, form_id, values, roles, sync_roles === true, apply_nickname === true);
  panelAudit(req, 'Участник изменён', req.params.id);
  return { ok: true };
}));
app.post('/api/roster/:id/remove', rosterRoute(async req => {
  if (!snowflake(req.params.id)) throw new Error('Некорректный ID.');
  removeRoster(req.params.id); panelAudit(req, 'Участник удалён из списка', req.params.id); return { ok: true };
}));
app.post('/api/roster/:id/exclude', rosterRoute(async req => {
  if (!snowflake(req.params.id)) throw new Error('Некорректный ID.');
  await excludeMember(req.params.id); panelAudit(req, 'Участник исключён', req.params.id); return { ok: true };
}));
const shortText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,36}$/.test(value);
app.get('/api/features', (_req, res) => {
  const c = config(), checks = checksConfig();
  const forms = c.forms.map(f => ({ ...f, fields: f.fields.map(x => ({
    ...x, rule: checks.field_rules[f.id + ':' + x.id] || {}
  })) }));
  res.json({ forms, panel_title: c.panel_title, panel_description: c.panel_description,
    voice_hubs: c.voice_hubs, review_roles: [...new Set([...checks.review_roles, c.reviewer_role].filter(Boolean))],
    block_pending: checks.block_pending, rejection_cooldown_hours: checks.rejection_cooldown_hours,
    application_channel: c.application_channel, review_channel: c.review_channel, members_channel: c.members_channel });
});
app.get('/api/resources', async (req, res) => {
  try { res.json(await resources(req.query.refresh === '1')); }
  catch (e) { res.status(409).json({ error: e.message }); }
});
app.post('/api/features', (req, res) => {
  const d = req.body || {};
  const forms = d.forms;
  const hubs = d.voice_hubs;
  const invalid = () => res.status(400).json({ error: 'Проверь поля форм и войсов.' });
  if (!idList(d.review_roles) || typeof d.block_pending !== 'boolean' ||
      !Number.isInteger(d.rejection_cooldown_hours) || d.rejection_cooldown_hours < 0 ||
      d.rejection_cooldown_hours > 8760) return invalid();
  if (!Array.isArray(forms) || forms.length < 1 || forms.length > 5 ||
      new Set(forms.map(f => f?.id)).size !== forms.length) return invalid();
  for (const f of forms) {
    if (!f || !identifier(f.id) || !shortText(f.label, 80) || !shortText(f.title, 45) ||
        !Array.isArray(f.fields) || f.fields.length < 1 || f.fields.length > 5 ||
        new Set(f.fields.map(x => x?.id)).size !== f.fields.length ||
        !idList(f.approved_roles || []) || typeof f.nickname_template !== 'string' ||
        f.nickname_template.length > 100) return invalid();
    for (const x of f.fields) {
      if (!x || !identifier(x.id) || !shortText(x.label, 45) ||
          (x.placeholder && (typeof x.placeholder !== 'string' || x.placeholder.length > 100)) ||
          (x.validation && !['text', 'number', 'url'].includes(x.validation)) ||
          !Number.isInteger(x.max_length) || x.max_length < 1 || x.max_length > 1000) return invalid();
    }
  }
  if (!Array.isArray(hubs) || hubs.length > 20 || new Set(hubs.map(h => h?.id)).size !== hubs.length) return invalid();
  for (const h of hubs) {
    if (!h || !snowflake(h.id) || !shortText(h.template, 100) ||
        !Number.isInteger(h.limit) || h.limit < 0 || h.limit > 99 ||
        (h.category_id && h.category_id !== 'none' && !snowflake(h.category_id))) return invalid();
  }
  if (!shortText(d.panel_title, 256) || !shortText(d.panel_description, 1000) ||
      !snowflake(d.application_channel) || !snowflake(d.review_channel) || !snowflake(d.members_channel)) return invalid();
  const fieldRules = {};
  try {
    for (const f of forms) for (const x of f.fields) {
      const rule = normalizeRule(x.rule || {});
      if (Object.keys(rule).length) fieldRules[f.id + ':' + x.id] = rule;
    }
  } catch (e) { return res.status(400).json({ error: e.message }); }
  const cleanForms = forms.map(f => ({ id: f.id, label: f.label.trim(), title: f.title.trim(),
    approved_roles: [...new Set(f.approved_roles || [])], nickname_template: f.nickname_template.trim(),
    fields: f.fields.map(x => ({ id: x.id, label: x.label.trim(), placeholder: String(x.placeholder || ''),
      required: x.required !== false, paragraph: x.paragraph === true, max_length: x.max_length,
      validation: x.validation || 'text' })) }));
  const cleanHubs = hubs.map(h => ({ id: h.id, template: h.template.trim(), limit: h.limit,
    controls: h.controls !== false, category_id: h.category_id || '' }));
  saveConfig({ ...config(), forms: cleanForms, voice_hubs: cleanHubs,
    panel_title: d.panel_title.trim(), panel_description: d.panel_description.trim(),
    application_channel: d.application_channel, review_channel: d.review_channel, members_channel: d.members_channel,
    reviewer_role: '', approved_role: '', checks: { review_roles: [...new Set(d.review_roles)],
      block_pending: d.block_pending, rejection_cooldown_hours: d.rejection_cooldown_hours, field_rules: fieldRules } });
  res.json({ ok: true });
});
app.post('/api/publish', async (_req, res) => {
  try { const channel = await publishForms(); res.json({ ok: true, channel }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/lobbies', async (req, res) => {
  try {
    const name = req.body?.name?.trim();
    const parent = req.body?.parent || '';
    if (!shortText(name, 100) || (parent && !snowflake(parent))) throw new Error('Проверь название и категорию.');
    const c = config();
    if (c.voice_hubs.length >= 20) throw new Error('Достигнут лимит входных войсов.');
    const channel = await createLobby(name, parent);
    const live = config();
    saveConfig({ ...live, voice_hubs: [...live.voice_hubs, { id: channel.id, template: '🔊 {user}', limit: 0, controls: true }] });
    res.json({ channel });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/start', async (_req, res) => {
  try { await startBot(); res.json({ ok: true }); }
  catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/stop', async (_req, res) => { await stopBot(); res.json({ ok: true }); });
app.use((error, _req, res, _next) => {
  log('Ошибка панели: ' + error.message);
  res.status(500).json({ error: 'Ошибка панели. Проверь журнал.' });
});
const server = app.listen(port, hosted ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(hosted ? `Панель слушает 0.0.0.0:${port}` : `Открой http://127.0.0.1:${port}/login?key=${accessKey}`);
  if (hosted && token()) startBot().catch(error => log(error.message));
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => { await stopBot(); server.close(() => process.exit(0)); });
}
