import express from 'express';
import session from 'express-session';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { root, config, saveConfig, token, saveToken } from './store.js';
import { startBot, stopBot, botStatus, getLog, log } from './bot.js';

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
  .replaceAll("{{ url_for('login') }}", '/login');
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
app.use((req, res, next) => {
  if (!req.session.auth) return req.path === '/' ? res.redirect('/login') : res.sendStatus(403);
  if (req.method !== 'GET' && !equal(req.get('X-CSRF-Token'), req.session.csrf)) return res.sendStatus(403);
  next();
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
  saveConfig(result);
  res.json({ ok: true });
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
