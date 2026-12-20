import { randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './store.js';
import { canConfigure } from './checks.js';
import { memberRoles } from './bot.js';

export function oauthReady() {
  return !!(process.env.DISCORD_CLIENT_ID && process.env.DISCORD_CLIENT_SECRET &&
    process.env.DISCORD_REDIRECT_URI && config().guild_id);
}
function same(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return !!x.length && x.length === y.length && timingSafeEqual(x, y);
}
async function discord(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Discord не подтвердил доступ.');
  return response.json();
}
export function registerStaffAuth(app) {
  app.get('/auth/discord', (req, res) => {
    if (!oauthReady()) return res.status(503).send('Вход Discord ещё не настроен.');
    const state = randomBytes(32).toString('hex');
    req.session.oauthState = state;
    const url = new URL('https://discord.com/oauth2/authorize');
    url.search = new URLSearchParams({
      client_id: process.env.DISCORD_CLIENT_ID, redirect_uri: process.env.DISCORD_REDIRECT_URI,
      response_type: 'code', scope: 'identify guilds.members.read', state
    });
    req.session.save(error => error ? res.sendStatus(500) : res.redirect(url.toString()));
  });
  app.get('/auth/discord/callback', async (req, res) => {
    if (!oauthReady() || !same(req.query.state, req.session.oauthState) || typeof req.query.code !== 'string') {
      return res.status(400).send('Вход отменён или срок запроса истёк. Повтори вход.');
    }
    delete req.session.oauthState;
    try {
      const grant = await discord('https://discord.com/api/v10/oauth2/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: process.env.DISCORD_CLIENT_ID,
          client_secret: process.env.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code',
          code: req.query.code, redirect_uri: process.env.DISCORD_REDIRECT_URI })
      });
      const headers = { Authorization: 'Bearer ' + grant.access_token };
      const user = await discord('https://discord.com/api/v10/users/@me', { headers });
      const member = await discord('https://discord.com/api/v10/users/@me/guilds/' + config().guild_id + '/member', { headers });
      if (!canConfigure(user.id, member.roles || [])) return res.status(403).send('У аккаунта нет доступа к настройке проверок.');
      // Check the live guild membership as well, so access can be revoked.
      if (!canConfigure(user.id, await memberRoles(user.id))) return res.sendStatus(403);
      req.session.regenerate(error => {
        if (error) return res.sendStatus(500);
        req.session.auth = true; req.session.access = 'checks'; req.session.userId = user.id;
        req.session.csrf = randomBytes(32).toString('hex');
        req.session.cookie.maxAge = 30 * 60 * 1000;
        req.session.save(err => err ? res.sendStatus(500) : res.redirect('/checks'));
      });
    } catch { res.status(403).send('Не удалось подтвердить доступ. Проверь роль и подключение бота.'); }
  });
}
export async function authorizeChecks(req, res, next) {
  if (!req.session.auth) return res.redirect('/login');
  if (req.session.access !== 'checks') return next();
  try {
    if (!canConfigure(req.session.userId, await memberRoles(req.session.userId))) throw new Error();
    next();
  } catch { req.session.destroy(() => {}); res.status(403).send('Доступ к настройкам отозван или бот недоступен.'); }
}
