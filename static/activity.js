(() => {
  const form = document.querySelector('#activity-settings');
  if (!form) return;
  const addLine = (parent, text) => {
    const line = document.createElement('p');
    line.textContent = text;
    parent.append(line);
  };
  const date = n => new Date(Number(n)).toLocaleString('ru-RU');
  const avg = n => n === null ? '—' : Number(n).toFixed(1);
  async function load() {
    const [data, stats] = await Promise.all([api('/api/activity'), api('/api/activity/opponents')]);
    for (const [key, value] of Object.entries(data.settings)) {
      if (form.elements[key]) form.elements[key].value = value;
    }
    const events = document.querySelector('#activity-list'), losses = document.querySelector('#loss-list');
    const opponents = document.querySelector('#opponent-list');
    events.replaceChildren(); losses.replaceChildren(); opponents.replaceChildren();
    for (const r of data.events) addLine(events, date(r.at) + ' · ' + r.action + ' · ' + r.details);
    for (const r of data.losses) addLine(losses, date(r.at) + ' · ' + r.name);
    if (!data.events.length) addLine(events, 'Действий пока нет.');
    if (!data.losses.length) addLine(losses, 'Потерь пока нет.');
    addLine(opponents, 'Начало вайпа · ' + date(stats.wipe.started));
    addLine(opponents, 'Конфликтов · ' + stats.totals.count + ' · Побед · ' + stats.totals.wins +
      ' · Поражений · ' + stats.totals.losses);
    for (const g of stats.groups) addLine(opponents, g.name + ' · ' + g.count + ' конфликтов · ' +
      g.wins + ' побед / ' + g.losses + ' поражений · в среднем ' + avg(g.avgOurs) + ' / ' + avg(g.avgTheirs));
    if (!stats.groups.length) addLine(opponents, 'Результатов за вайп пока нет.');
  }
  const refresh = () => load().catch(error => toast(error.message));
  document.addEventListener('DOMContentLoaded', refresh);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('/api/activity/settings', Object.fromEntries(new FormData(form))); toast('Настройки сохранены.'); }
    catch (error) { toast(error.message); }
  });
  document.querySelector('#refresh-activity').onclick = refresh;
  for (const [id, path] of [['#publish-losses', '/api/activity/publish-losses'],
    ['#publish-opponents', '/api/activity/publish-opponents']]) {
    document.querySelector(id).onclick = async () => {
      try { await api(path, {}); toast('Отчёт обновлён.'); } catch (error) { toast(error.message); }
    };
  }
  document.querySelector('#new-wipe').onclick = async () => {
    if (!confirm('Начать новый вайп? Текущая статистика останется в базе.')) return;
    try { await api('/api/activity/new-wipe', { confirm: 'NEW_WIPE' }); toast('Новый вайп начат.'); await refresh(); }
    catch (error) { toast(error.message); }
  };
})();
