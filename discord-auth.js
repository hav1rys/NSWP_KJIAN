import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const DISCORD_ADMIN_ID = '652927337016328212';
export function discordAuthConfig() {
  const clientId = (process.env.DISCORD_CLIENT_ID || '').trim();
  const clientSecret = (process.env.DISCORD_CLIENT_SECRET || '').trim();
  const redirectUri = (process.env.DISCORD_REDIRECT_URI || '').trim();
  if (!/^\d{17,20}$/.test(clientId) || !clientSecret || !redirectUri) return null;
  try {
    const url = new URL(redirectUri);
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
        url.username || url.password || url.search || url.hash || url.pathname !== '/auth/discord/callback') return null;
  } catch { return null; }
  return { clientId, clientSecret, redirectUri };
}
export function newDiscordAuthorization(config) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL('https://discord.com/oauth2/authorize');
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code',
    scope: 'identify', state, code_challenge: challenge, code_challenge_method: 'S256'
  }).toString();
  return { url: url.toString(), state, verifier, created: Date.now() };
}
export function validDiscordState(saved, received) {
  if (!saved || typeof received !== 'string' || Date.now() - saved.created > 10 * 60 * 1000) return false;
  const a = Buffer.from(saved.state), b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}
export async function discordIdentity(config, code, verifier) {
  const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'authorization_code',
      code, redirect_uri: config.redirectUri, code_verifier: verifier
    }), signal: AbortSignal.timeout(10000)
  });
  if (!tokenResponse.ok) throw new Error('Discord не принял код авторизации.');
  const { access_token } = await tokenResponse.json();
  if (!access_token) throw new Error('Discord не вернул токен.');
  const userResponse = await fetch('https://discord.com/api/v10/users/@me', {
    headers: { Authorization: 'Bearer ' + access_token }, signal: AbortSignal.timeout(10000)
  });
  if (!userResponse.ok) throw new Error('Не удалось получить профиль Discord.');
  return await userResponse.json();
}
