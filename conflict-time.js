import { nextClockTime, datedClockTime } from './conflict-parser.js';
import { one, run } from './store.js';

export function validZone(zone) {
  if (typeof zone !== 'string' || zone.length > 80) return false;
  try { new Intl.DateTimeFormat('en-GB', { timeZone: zone }).format(); return true; } catch { return false; }
}
export const userZone = user => one('SELECT timezone FROM user_timezones WHERE user=?', user)?.timezone || '';
export function saveUserZone(user, zone) {
  if (!validZone(zone)) throw new Error('Укажи часовой пояс IANA, например Europe/Moscow.');
  run('INSERT OR REPLACE INTO user_timezones (user,timezone) VALUES (?,?)', user, zone);
}
export function parseUserTime(value, zone, now = Date.now()) {
  const text = String(value).trim();
  const stamp = text.match(/^<t:(\d{9,12})(?::[tTdDfFR])?>$/);
  if (stamp) return Number(stamp[1]) * 1000;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/i.test(text)) {
    const time = Date.parse(text);
    if (Number.isFinite(time)) return time;
  }
  const date = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})$/);
  const clock = text.match(/^(\d{1,2}):(\d{2})$/);
  if (!date && !clock) throw new Error('Укажи ЧЧ:ММ, ДД.ММ.ГГГГ ЧЧ:ММ или Discord-метку <t:…:R>.');
  if (!validZone(zone)) throw new Error('Сначала укажи свой часовой пояс командой /часовой-пояс.');
  const at = date ? datedClockTime(+date[1], +date[2], +date[3], +date[4], +date[5], zone)
    : nextClockTime(+clock[1], +clock[2], zone, now);
  if (!at) throw new Error('Некорректная дата или время.');
  return at;
}
export function timeSuggestions(query, zone, now = Date.now()) {
  if (!validZone(zone)) return [];
  const q = String(query || '').trim();
  const exact = q.match(/^\d{1,2}:\d{2}$/);
  if (exact) {
    try {
      const at = parseUserTime(q, zone, now), value = '<t:' + Math.floor(at / 1000) + ':R>';
      return [{ name: q + ' · ' + zone, value }];
    } catch { return []; }
  }
  const format = new Intl.DateTimeFormat('ru-RU', { timeZone: zone, day: '2-digit', month: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const start = Math.ceil(now / 3600000) * 3600000;
  return Array.from({ length: 48 }, (_, i) => {
    const at = start + i * 3600000, label = format.format(at);
    return { name: label + ' · ' + zone, value: '<t:' + Math.floor(at / 1000) + ':R>' };
  }).filter(x => !q || x.name.toLowerCase().includes(q.toLowerCase())).slice(0, 25);
}
