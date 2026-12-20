import { nextClockTime, datedClockTime } from './conflict-parser.js';
import { one, run } from './store.js';

export const mskZones = Array.from({ length: 24 }, (_, i) => i - 12)
  .map(n => 'MSK' + (n >= 0 ? '+' : '') + n);
const fixedOffset = zone => {
  const m = String(zone || '').match(/^MSK([+-])(\d{1,2})$/i);
  if (!m) return null;
  const n = Number(m[2]) * (m[1] === '-' ? -1 : 1);
  return n >= -12 && n <= 11 ? n * 60 : null;
};
export function validZone(zone) {
  if (typeof zone !== 'string' || zone.length > 80) return false;
  if (fixedOffset(zone) !== null) return true;
  try { new Intl.DateTimeFormat('en-GB', { timeZone: zone }).format(); return true; } catch { return false; }
}
export const userZone = user => one('SELECT timezone FROM user_timezones WHERE user=?', user)?.timezone || '';
export function saveUserZone(user, zone) {
  if (fixedOffset(zone) === null) throw new Error('Выбери смещение MSK из списка.');
  const offset = fixedOffset(zone) / 60;
  zone = 'MSK' + (offset >= 0 ? '+' : '') + offset;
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
  const offset = fixedOffset(zone);
  let at;
  if (offset !== null) {
    const shift = (180 + offset) * 60000;
    if (date) {
      const local = datedClockTime(+date[1], +date[2], +date[3], +date[4], +date[5], 'UTC');
      at = local === null ? null : local - shift;
    } else {
      const h = +clock[1], m = +clock[2];
      if (h > 23 || m > 59) throw new Error('Некорректное время.');
      const day = Math.floor((now + shift) / 86400000) * 86400000;
      at = day + (h * 60 + m) * 60000 - shift;
      if (at < Math.floor(now / 60000) * 60000) at += 86400000;
    }
  } else {
    at = date ? datedClockTime(+date[1], +date[2], +date[3], +date[4], +date[5], zone)
      : nextClockTime(+clock[1], +clock[2], zone, now);
  }
  if (!at) throw new Error('Некорректная дата или время.');
  return at;
}
export function nextScheduledTime(at, slots) {
  at = Math.floor(at / 60000) * 60000;
  const shift = 180 * 60000, day = Math.floor((at + shift) / 86400000) * 86400000 - shift;
  const minutes = slots.map(s => {
    const m = s.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    return m ? +m[1] * 60 + +m[2] : null;
  }).filter(n => n !== null);
  if (!minutes.length) throw new Error('В панели не задано расписание.');
  const candidates = [0, 1, 2].flatMap(d => minutes.map(m => day + d * 86400000 + m * 60000));
  return Math.min(...candidates.filter(t => t >= at));
}
export function timeSuggestions(query, zone, slots, now = Date.now()) {
  if (!validZone(zone)) return [];
  const q = String(query || '').trim();
  const exact = q.match(/^\d{1,2}:\d{2}$/);
  if (exact) {
    try {
      const at = nextScheduledTime(parseUserTime(q, zone, now), slots), value = '<t:' + Math.floor(at / 1000) + ':R>';
      return [{ name: localLabel(at, zone) + ' · ближайший слот', value }];
    } catch { return []; }
  }
  if (!slots?.length) return [];
  const first = nextScheduledTime(now, slots), choices = [];
  for (let at = first, i = 0; i < slots.length; i++) {
    choices.push({ name: localLabel(at, zone), value: '<t:' + Math.floor(at / 1000) + ':R>' });
    at = nextScheduledTime(at + 60000, slots);
  }
  return choices.filter(x => !q || x.name.toLowerCase().includes(q.toLowerCase())).slice(0, 25);
}
function localLabel(at, zone) {
  const offset = fixedOffset(zone);
  const local = offset === null
    ? new Intl.DateTimeFormat('ru-RU', { timeZone: zone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
    : new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at + (180 + offset) * 60000);
  const msk = new Date(at + 180 * 60000).toISOString().slice(11, 16);
  return local + ' · МСК ' + msk;
}
