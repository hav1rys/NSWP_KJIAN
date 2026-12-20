import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile, writeFile, rename, unlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const lifetime = 8 * 60 * 60 * 1000;
const missing = error => error?.code === 'ENOENT';
export function panelSessionSecret(dataDir) {
  const supplied = process.env.PANEL_SESSION_SECRET;
  if (supplied) {
    if (supplied.length < 32) throw new Error('PANEL_SESSION_SECRET должен содержать минимум 32 символа.');
    return supplied;
  }
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, 'panel-session.key');
  try {
    const saved = readFileSync(file, 'utf8').trim();
    if (saved.length < 32) throw new Error('Файл ключа сессий повреждён.');
    return saved;
  }
  catch (error) { if (!missing(error)) throw error; }
  const secret = randomBytes(48).toString('hex');
  try { writeFileSync(file, secret, { flag: 'wx', mode: 0o600 }); return secret; }
  catch (error) { if (error.code !== 'EEXIST') throw error; return readFileSync(file, 'utf8').trim(); }
}
export function createPanelSessionStore(Store, dataDir) {
  const directory = join(dataDir, 'panel-sessions');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = id => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{20,128}$/.test(id)) throw new Error('Некорректный ID сессии.');
    return join(directory, id + '.json');
  };
  const remove = async file => { try { await unlink(file); } catch (error) { if (!missing(error)) throw error; } };
  class PanelSessionStore extends Store {
    get(id, callback) {
      (async () => {
        const file = path(id);
        let raw;
        try { raw = await readFile(file, 'utf8'); }
        catch (error) { if (missing(error)) return null; throw error; }
        let data;
        try { data = JSON.parse(raw); } catch { await remove(file); return null; }
        if (!Number.isFinite(data.expires) || data.expires <= Date.now()) { await remove(file); return null; }
        return data.session;
      })().then(value => callback(null, value), callback);
    }
    set(id, session, callback = () => {}) {
      (async () => {
        const file = path(id), temp = file + '.' + randomBytes(8).toString('hex') + '.tmp';
        const cookieExpiry = new Date(session.cookie?.expires || 0).getTime();
        const expires = Number.isFinite(cookieExpiry) && cookieExpiry > 0 ? cookieExpiry : Date.now() + lifetime;
        try {
          await writeFile(temp, JSON.stringify({ expires, session }), { mode: 0o600, flag: 'wx' });
          await rename(temp, file);
        } finally { await remove(temp).catch(() => {}); }
      })().then(() => callback(null), callback);
    }
    destroy(id, callback = () => {}) {
      (async () => remove(path(id)))().then(() => callback(null), callback);
    }
    touch(_id, _session, callback = () => {}) { callback(null); }
  }
  async function cleanup() {
    const files = await readdir(directory);
    for (const name of files) {
      if (!/^[A-Za-z0-9_-]{20,128}\.json$/.test(name)) continue;
      const file = join(directory, name);
      try {
        const data = JSON.parse(await readFile(file, 'utf8'));
        if (!Number.isFinite(data.expires) || data.expires <= Date.now()) await remove(file);
      } catch (error) { if (!missing(error)) continue; }
    }
  }
  cleanup().catch(() => {});
  const timer = setInterval(() => cleanup().catch(() => {}), 30 * 60 * 1000);
  timer.unref();
  return new PanelSessionStore();
}
