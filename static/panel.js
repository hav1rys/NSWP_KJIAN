const csrf = document.querySelector('meta[name="csrf"]').content;
const form = document.querySelector("#config-form");
const $ = selector => document.querySelector(selector);
let currentPage = "overview";
let toastTimer;
const titles = {overview: "Обзор", config: "Настройки", logs: "Журнал", forms: "Заявки в клан", voices: "Голосовые каналы", roster: "Участники клана"};

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4500);
}

async function api(path, data) {
  const options = data === undefined ? {} : {
    method: "POST",
    headers: {"Content-Type": "application/json", "X-CSRF-Token": csrf},
    body: JSON.stringify(data)
  };
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Ошибка запроса.");
  return result;
}

function showPage(page) {
  currentPage = page;
  document.querySelectorAll(".page").forEach(el => { el.hidden = el.id !== page; });
  document.querySelectorAll(".nav").forEach(el => el.classList.toggle("active", el.dataset.page === page));
  $("#crumb").textContent = titles[page];
  if (page === "logs") refreshLog();
  document.dispatchEvent(new CustomEvent("panel-page", {detail: page}));
}

document.querySelectorAll("[data-page]").forEach(el => {
  el.addEventListener("click", () => showPage(el.dataset.page));
});
$("#logout").onclick = async () => {
  try { await api("/logout", {}); window.location.assign("/login"); }
  catch (error) { toast(error.message); }
};

async function refreshState(fill = false) {
  try {
    const state = await api("/api/state");
    $("#status").className = "status " + (state.ready ? "on" : "off");
    $("#status-text").textContent = state.ready ? "Подключён к Discord" : state.running ? "Подключение" : "Остановлен";
    $("#status-desc").textContent = state.running
      ? "Состояние подключения обновляется автоматически. Ошибки доступны в журнале."
      : "Запусти бота после настройки подключения.";
    $("#start").disabled = state.running;
    $("#stop").disabled = !state.running;
    $("#app-id").textContent = state.config.application_channel;
    $("#member-id").textContent = state.config.members_channel;
    $("#voice-id").textContent = "Входных каналов " + (state.config.voice_hubs?.length || 0);
    $("#token-state").textContent = state.token_set ? "Токен сохранён." : "Токен ещё не указан.";
    if (fill) {
      Object.entries(state.config).forEach(([key, value]) => { if (form.elements[key]) form.elements[key].value = value; });
    }
  } catch (error) {
    $("#status-text").textContent = "Нет связи";
    $("#start").disabled = true;
    $("#stop").disabled = true;
    if (fill) toast(error.message);
  }
}

async function refreshLog() {
  try {
    const result = await api("/api/log");
    $("#log-output").textContent = result.log || "Журнал пуст.";
  } catch (error) { toast(error.message); }
}

for (const action of ["start", "stop"]) {
  $("#" + action).addEventListener("click", async () => {
    try {
      await api("/api/" + action, {});
      toast(action === "start" ? "Процесс запущен. Проверь журнал подключения." : "Бот остановлен.");
    } catch (error) { toast(error.message); }
    await refreshState();
  });
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  try {
    await api("/api/config", data);
    form.elements.token.value = "";
    toast("Настройки сохранены.");
    await refreshState(true);
  } catch (error) { toast(error.message); }
});

$("#refresh").addEventListener("click", refreshLog);
$("#start").disabled = true;
$("#stop").disabled = true;
refreshState(true);
setInterval(() => {
  refreshState();
  if (currentPage === "logs") refreshLog();
}, 5000);
