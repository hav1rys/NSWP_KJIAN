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
  let t = Math.ceil(now / 60000) * 60000;
  for (let i = 0; i < 1500; i++, t += 60000) {
    const parts = Object.fromEntries(formatter.formatToParts(t).map(p => [p.type, p.value]));
    if (Number(parts.hour) === hour && Number(parts.minute) === minute) return t;
  }
  return null;
}
export function parseConflict(command, ocr = '', timezone = 'Europe/Moscow', now = Date.now()) {
  const parts = command.split('|').map(s => s.trim());
  const manualMinutes = parts[0].match(/@time\s+(\d{1,4})(?!\d)/iu);
  const conflictType = text => {
    const defense = /защит|оборон|defen[cs]e/iu.test(text), attack = /атак|attack/iu.test(text);
    return defense === attack ? '' : defense ? 'defense' : 'attack';
  };
  const manualType = parts.slice(1).map(p => /^(?:защита|оборона|defen[cs]e|атака|attack)$/iu.test(p) ? conflictType(p) : '').find(Boolean);
  const manualName = parts.slice(1).find(p => p && !formatFrom(p) &&
    !/^(?:защита|оборона|defen[cs]e|атака|attack)$/iu.test(p)) || '';
  const nameMatch = ocr.match(/(?:название|объект|бизнес|место)\s*[:—-]\s*([^\r\n]{2,80})/iu);
  const name = (manualName || nameMatch?.[1] || (/(?:арт[\s-]*галерея)/iu.test(ocr) ? 'Арт-галерея' : '')).trim().slice(0, 70);
  const format = formatFrom(parts.slice(1).join(' ')) || formatFrom(ocr);
  const minutesMatch = ocr.match(/через\s+(\d{1,4})\s*мин(?:ут(?:а|ы|у)?)?\.?(?![а-яё])|(\d{1,4})\s*мин(?:ут(?:а|ы|у)?)?\.?(?![а-яё])/iu);
  const minutes = manualMinutes ? Number(manualMinutes[1]) : minutesMatch ? Number(minutesMatch[1] || minutesMatch[2]) : null;
  let at = minutes !== null && minutes >= 1 && minutes <= 10080 ? now + minutes * 60000 : null;
  if (!manualMinutes && !at) {
    const clocks = [...ocr.matchAll(/(?:начало|время|начн[её]тся)\s*[:—-]?\s*([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/giu)];
    if (clocks.length === 1) at = nextClockTime(Number(clocks[0][1]), Number(clocks[0][2]), timezone, now);
  }
  const type = manualType || conflictType(ocr) || conflictType(parts[0]) || '';
  return { name, format, at, type, complete: Boolean(name && format && at) };
}
export { formatFrom };
