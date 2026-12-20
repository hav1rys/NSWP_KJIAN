const csrf = document.querySelector('meta[name="csrf"]').content;
const page = document.querySelector('meta[name="panel-page"]').content;
const $ = selector => document.querySelector(selector);
const form = $('#config-form');
let toastTimer, polling = false;
function toast(message) {
  const el = $('#toast'); el.textContent = message; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 4500);
}
async function api(path, data) {
  const options = data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: JSON.stringify(data)
  };
  const response = await fetch(path, options);
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Ошибка запроса. Проверь вход в панель.');
  return result;
}
function setText(id, value) { const el = $(id); if (el) el.textContent = value; }
function showStatus(state) {
  if (page !== 'overview') return;
  $('#status').className = 'status ' + (state.ready ? 'on' : 'off');
  setText('#status-text', state.ready ? 'Подключён к Discord' : state.running ? 'Подключение' : 'Остановлен');
  setText('#status-desc', state.running ? 'Ошибки доступны в журнале.' : 'Запусти бота после настройки подключения.');
  $('#start').disabled = state.running; $('#stop').disabled = !state.running;
}
async function refreshState(fill = false) {
  if (page !== 'overview' && page !== 'config') return;
  try {
    if (!fill) { if (page === 'overview') showStatus(await api('/api/status')); return; }
    const state = await api('/api/state');
    showStatus(state);
    setText('#app-id', state.config.application_channel);
    setText('#member-id', state.config.members_channel);
    setText('#voice-id', 'Входных каналов ' + (state.config.voice_hubs?.length || 0));
    setText('#token-state', state.token_set ? 'Токен сохранён.' : 'Токен ещё не указан.');
    if (form) for (const [key, value] of Object.entries(state.config)) {
      if (form.elements[key]) form.elements[key].value = value;
    }
  } catch (error) { if (fill) toast(error.message); }
}
async function refreshLog() {
  try { setText('#log-output', (await api('/api/log')).log || 'Журнал пуст.'); }
  catch (error) { toast(error.message); }
}
document.querySelectorAll('[data-page]').forEach(el => {
  el.classList.toggle('active', el.dataset.page === page);
  el.addEventListener('click', () => { if (el.dataset.page !== page) location.assign('/panel/' + el.dataset.page); });
});
const titles = { overview: 'Обзор', forms: 'Заявки в клан', voices: 'Голосовые каналы',
  roster: 'Участники клана', conflicts: 'Конфликты', businesses: 'Бизнесы клана', activity: 'Журнал клана', config: 'Настройки', logs: 'Журнал' };
setText('#crumb', titles[page]);
$('#logout').onclick = async () => {
  try { await api('/logout', {}); location.assign('/login'); } catch (error) { toast(error.message); }
};
for (const action of ['start', 'stop']) {
  const button = $('#' + action);
  if (button) button.onclick = async () => {
    try { await api('/api/' + action, {}); toast(action === 'start' ? 'Процесс запущен.' : 'Бот остановлен.'); }
    catch (error) { toast(error.message); }
    await refreshState();
  };
}
if (form) form.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await api('/api/config', Object.fromEntries(new FormData(form).entries()));
    form.elements.token.value = ''; toast('Настройки сохранены.'); await refreshState(true);
  } catch (error) { toast(error.message); }
});
if ($('#refresh')) $('#refresh').onclick = refreshLog;
document.addEventListener('DOMContentLoaded', () => {
  if (page === 'overview' || page === 'config') refreshState(true);
  if (page === 'logs') refreshLog();
  document.dispatchEvent(new CustomEvent('panel-page', { detail: page }));
  if (page === 'overview' || page === 'logs') setInterval(async () => {
    if (document.hidden || polling) return;
    polling = true;
    try { if (page === 'overview') await refreshState(); else await refreshLog(); }
    finally { polling = false; }
  }, 20000);
});
