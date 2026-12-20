import express from 'express';
import session from 'express-session';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { root, config, saveConfig, token, saveToken } from './store.js';
import { startBot, stopBot, botStatus, getLog, log, resources, publishForms, createLobby } from './bot.js';
import { checksConfig } from './checks.js';
import { oauthReady, registerStaffAuth, authorizeChecks } from './staff-auth.js';

const hosted = !!process.env.PORT || process.env.PANEL_HOSTED === '1';
const port = Number(process.env.PORT || (hosted ? 3000 : 8765));
const password = process.env.PANEL_PASSWORD || '';
if (hosted && password.length < 12) {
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
  name: 'clan.sid', secret: randomBytes(48).toString('hex'), resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, secure: hosted, sameSite: 'lax', maxAge: 8 * 60 * 60 * 1000 }
}));
function completeLogin(req, res) {
  req.session.regenerate(error => {
    if (error) return res.sendStatus(500);
    req.session.auth = true;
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
  .replaceAll("{{ url_for('login') }}", '/login')
  .replace('<!-- DISCORD_LOGIN -->', oauthReady() ? '<a class="secondary discord-login" href="/auth/discord">Войти через Discord для настройки проверок</a>' : '');
app.get('/login', (req, res) => {
  if (hosted) return res.type('html').send(loginHtml.replace(/{% if error %}[\s\S]*?{% endif %}/g, ''));
  if (!equal(req.query.key, accessKey)) return res.sendStatus(403);
  completeLogin(req, res);
});
app.post('/login', (req, res) => {
  if (!hosted) return res.sendStatus(403);
  const key = req.ip, now = Date.now();
  const recent = (attempts.get(key) || []).filter(t => now - t < 60000);
  if (recent.length >= 10) return res.status(429).send('Слишком много попыток. Попробуй через минуту.');
  if (!equal(req.body?.password, password)) {
    attempts.set(key, [...recent, now]);
    return res.status(401).type('html').send(loginHtml.replace(/{% if error %}[\s\S]*?{% endif %}/g, '<p class="login-error">Неверный пароль.</p>'));
  }
  attempts.delete(key);
  completeLogin(req, res);
});
registerStaffAuth(app);
app.use((req, res, next) => {
  if (!req.session.auth) return req.path === '/' ? res.redirect('/login') : res.sendStatus(403);
  if (req.session.access === 'checks' && !['/checks', '/api/checks', '/api/checks/rules', '/api/checks/logout'].includes(req.path)) {
    return req.path === '/' ? res.redirect('/checks') : res.sendStatus(403);
  }
  if (req.method !== 'GET' && !equal(req.get('X-CSRF-Token'), req.session.csrf)) return res.sendStatus(403);
  next();
});
app.get('/checks', authorizeChecks, (_req, res) => res.sendFile(resolve(root, 'templates/checks.html')));
app.get('/api/checks', authorizeChecks, (req, res) => {
  const c = checksConfig(), cfg = config();
  const admin = req.session.access !== 'checks';
  res.json({ admin, oauth: oauthReady(), csrf: req.session.csrf, rules: {
    block_pending: c.block_pending, rejection_cooldown_hours: c.rejection_cooldown_hours, field_rules: c.field_rules
  }, forms: cfg.forms.map(f => ({ id: f.id, label: f.label, fields: f.fields.map(x => ({ id: x.id, label: x.label })) })),
    ...(admin ? { access: { review_roles: [...new Set([...c.review_roles, cfg.reviewer_role].filter(Boolean))],
      reviewer_users: c.reviewer_users, configurator_roles: c.configurator_roles, configurator_users: c.configurator_users,
      allow_manage_guild: c.allow_manage_guild } } : {}) });
});
const idList = value => Array.isArray(value) && value.length <= 50 &&
  value.every(x => typeof x === 'string' && /^\d{17,20}$/.test(x) && BigInt(x) < 2n ** 64n);
app.post('/api/checks/access', authorizeChecks, (req, res) => {
  if (req.session.access === 'checks') return res.sendStatus(403);
  const d = req.body || {};
  const keys = ['review_roles', 'reviewer_users', 'configurator_roles', 'configurator_users'];
  if (keys.some(k => !idList(d[k]))) return res.status(400).json({ error: 'Укажи корректные ID ролей и пользователей.' });
  const access = Object.fromEntries(keys.map(k => [k, [...new Set(d[k])]]));
  saveConfig({ ...config(), reviewer_role: '', checks: { ...checksConfig(), ...access, allow_manage_guild: d.allow_manage_guild === true } });
  res.json({ ok: true });
});
app.post('/api/checks/rules', authorizeChecks, (req, res) => {
  const d = req.body || {};
  if (!Number.isInteger(d.rejection_cooldown_hours) || d.rejection_cooldown_hours < 0 ||
      d.rejection_cooldown_hours > 8760 || !d.field_rules || typeof d.field_rules !== 'object' || Array.isArray(d.field_rules)) {
    return res.status(400).json({ error: 'Проверь правила.' });
  }
  const validKeys = new Set(config().forms.flatMap(f => f.fields.map(x => f.id + ':' + x.id)));
  const rules = {};
  for (const [key, r] of Object.entries(d.field_rules)) {
    if (!validKeys.has(key) || !r || typeof r !== 'object') continue;
    const rule = {};
    for (const k of ['min', 'max']) {
      if (r[k] !== undefined && r[k] !== '') {
        if (typeof r[k] !== 'number' || !Number.isFinite(r[k]) || r[k] < 0 || r[k] > 1e9) return res.status(400).json({ error: 'Некорректная граница числа.' });
        rule[k] = r[k];
      }
    }
    if (rule.min !== undefined && rule.max !== undefined && rule.min > rule.max) return res.status(400).json({ error: 'Минимум больше максимума.' });
    if (r.domains?.length) {
      if (!Array.isArray(r.domains) || r.domains.length > 20 || r.domains.some(x =>
        typeof x !== 'string' || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(x) || x.length > 253)) {
        return res.status(400).json({ error: 'Укажи домены без https:// и пути.' });
      }
      if (rule.min !== undefined || rule.max !== undefined) return res.status(400).json({ error: 'Выбери числовую проверку или домены.' });
      rule.domains = r.domains.map(x => x.toLowerCase());
    }
    rules[key] = rule;
  }
  saveConfig({ ...config(), checks: { ...checksConfig(), block_pending: d.block_pending === true,
    rejection_cooldown_hours: d.rejection_cooldown_hours, field_rules: rules } });
  res.json({ ok: true });
});
app.post('/api/checks/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});
const html = readFileSync(resolve(root, 'templates/index.html'), 'utf8')
  .replaceAll("{{ url_for('static', filename='panel.css') }}", '/static/panel.css')
  .replaceAll("{{ url_for('static', filename='panel.js') }}", '/static/panel.js');
app.get('/', (req, res) => res.type('html').send(html.replace('{{ csrf }}', req.session.csrf)));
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
const shortText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,36}$/.test(value);
app.get('/api/features', (_req, res) => {
  const c = config();
  res.json({ forms: c.forms, panel_title: c.panel_title, panel_description: c.panel_description,
    voice_hubs: c.voice_hubs, reviewer_role: c.reviewer_role, approved_role: c.approved_role,
    application_channel: c.application_channel, review_channel: c.review_channel, members_channel: c.members_channel });
});
app.get('/api/resources', async (_req, res) => {
  try { res.json(await resources()); }
  catch (e) { res.status(409).json({ error: e.message }); }
});
app.post('/api/features', (req, res) => {
  const d = req.body || {};
  const forms = d.forms;
  const hubs = d.voice_hubs;
  const invalid = () => res.status(400).json({ error: 'Проверь поля форм и войсов.' });
  if (!Array.isArray(forms) || forms.length < 1 || forms.length > 5 ||
      new Set(forms.map(f => f?.id)).size !== forms.length) return invalid();
  for (const f of forms) {
    if (!f || !identifier(f.id) || !shortText(f.label, 80) || !shortText(f.title, 45) ||
        !Array.isArray(f.fields) || f.fields.length < 1 || f.fields.length > 5 ||
        new Set(f.fields.map(x => x?.id)).size !== f.fields.length) return invalid();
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
      !snowflake(d.application_channel) || !snowflake(d.review_channel) || !snowflake(d.members_channel) ||
      (d.reviewer_role && !snowflake(d.reviewer_role)) || (d.approved_role && !snowflake(d.approved_role))) return invalid();
  const cleanForms = forms.map(f => ({ id: f.id, label: f.label.trim(), title: f.title.trim(),
    fields: f.fields.map(x => ({ id: x.id, label: x.label.trim(), placeholder: String(x.placeholder || ''),
      required: x.required !== false, paragraph: x.paragraph === true, max_length: x.max_length,
      validation: x.validation || 'text' })) }));
  const cleanHubs = hubs.map(h => ({ id: h.id, template: h.template.trim(), limit: h.limit,
    controls: h.controls !== false, category_id: h.category_id || '' }));
  saveConfig({ ...config(), forms: cleanForms, voice_hubs: cleanHubs,
    panel_title: d.panel_title.trim(), panel_description: d.panel_description.trim(),
    application_channel: d.application_channel, review_channel: d.review_channel, members_channel: d.members_channel,
    reviewer_role: d.reviewer_role || '', approved_role: d.approved_role || '' });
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
