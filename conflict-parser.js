function formatFrom(text) {
  const m = text.match(/(?:^|[^\d])(\d{1,2})\s*(?:x|х|×|на|vs\.?)\s*(\d{1,2})(?!\d)/iu);
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2]);
  return a > 0 && b > 0 && a + b <= 99 ? { a, b, label: a + 'x' + b } : null;
}
function nextClockTime(hour, minute, timezone, now) {
  if (hour > 23 || minute > 59) return null;
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  let t = Math.floor(now / 60000) * 60000;
  for (let i = 0; i < 1500; i++, t += 60000) {
    const parts = Object.fromEntries(formatter.formatToParts(t).map(p => [p.type, p.value]));
    if (Number(parts.hour) === hour && Number(parts.minute) === minute) return t;
  }
  return null;
}
function datedClockTime(day, month, year, hour, minute, timezone) {
  if (hour > 23 || minute > 59 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const desired = Date.UTC(year, month - 1, day, hour, minute);
  const date = new Date(desired);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  let guess = desired;
  for (let i = 0; i < 4; i++) {
    const p = Object.fromEntries(formatter.formatToParts(guess).map(x => [x.type, Number(x.value)]));
    const actual = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    if (actual === desired) return guess;
    guess += desired - actual;
  }
  return null;
}
export function parseConflict(command, ocr = '', timezone = 'Europe/Moscow', now = Date.now()) {
  const parts = command.split('|').map(s => s.trim());
  const timestamp = parts[0].match(/<t:(\d{9,12})(?::[tTdDfFR])?>/);
  const dated = parts[0].match(/@time\s+(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})(?!\d)/iu);
  const clock = parts[0].match(/@time\s+(\d{1,2}):(\d{2})(?!\d)/iu);
  const manualMinutes = parts[0].match(/@time\s+(\d{1,4})(?![\d:.])(?:\s|$)/iu);
  const explicitTime = Boolean(timestamp || dated || clock || manualMinutes || /@time\s+\d+[.:]/iu.test(parts[0]));
  const conflictType = text => {
    const defense = /защит|оборон|defen[cs]e/iu.test(text), attack = /атак|attack/iu.test(text);
    return defense === attack ? '' : defense ? 'defense' : 'attack';
  };
  const manualType = parts.slice(1).map(p => /^(?:защита|оборона|defen[cs]e|атака|attack)$/iu.test(p) ? conflictType(p) : '').find(Boolean);
  const opponent = parts.slice(1).map(p => p.match(/^клан\s*[:=]\s*(.+)$/iu)?.[1]).find(Boolean) || '';
  const manualName = parts.slice(1).find(p => p && !/^клан\s*[:=]/iu.test(p) && !formatFrom(p) &&
    !/^(?:защита|оборона|defen[cs]e|атака|attack)$/iu.test(p)) || '';
  const nameMatch = ocr.match(/(?:название|объект|бизнес|место)\s*[:—-]\s*([^\r\n]{2,80})/iu);
  const name = (manualName || nameMatch?.[1] || (/(?:арт[\s-]*галерея)/iu.test(ocr) ? 'Арт-галерея' : '')).trim().slice(0, 70);
  const format = formatFrom(parts.slice(1).join(' ')) || formatFrom(ocr);
  const minutesMatch = ocr.match(/через\s+(\d{1,4})\s*мин(?:ут(?:а|ы|у)?)?\.?(?![а-яё])|(\d{1,4})\s*мин(?:ут(?:а|ы|у)?)?\.?(?![а-яё])/iu);
  const minutes = manualMinutes ? Number(manualMinutes[1]) : minutesMatch ? Number(minutesMatch[1] || minutesMatch[2]) : null;
  let at = timestamp ? Number(timestamp[1]) * 1000
    : dated ? datedClockTime(+dated[1], +dated[2], +dated[3], +dated[4], +dated[5], timezone)
    : clock ? nextClockTime(+clock[1], +clock[2], timezone, now)
    : minutes !== null && minutes >= 1 && minutes <= 10080 ? now + minutes * 60000 : null;
  if (!explicitTime && !at) {
    const clocks = [...ocr.matchAll(/(?:начало|время|начн[её]тся)\s*[:—-]?\s*([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/giu)];
    if (clocks.length === 1) at = nextClockTime(Number(clocks[0][1]), Number(clocks[0][2]), timezone, now);
  }
  const type = manualType || conflictType(ocr) || conflictType(parts[0]) || '';
  return { name, format, at, type, opponent, complete: Boolean(name && format && at) };
}
export { formatFrom, nextClockTime, datedClockTime };
