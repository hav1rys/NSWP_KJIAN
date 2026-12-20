(() => {
  const form = document.querySelector('#conflict-form');
  if (!form) return;
  document.addEventListener('DOMContentLoaded', async () => {
    try {
      const settings = await api('/api/conflicts');
      for (const [key, value] of Object.entries(settings)) {
        const field = form.elements[key];
        if (!field) continue;
        if (field.type === 'checkbox') field.checked = Boolean(value);
        else field.value = Array.isArray(value) ? value.join(', ') : value || '';
      }
    } catch (error) { toast(error.message); }
    try {
      const resources = await api('/api/resources');
      const list = document.querySelector('#conflict-categories');
      for (const category of (resources.channels || []).filter(channel => channel.type === 4)) {
        const option = document.createElement('option');
        option.value = category.id; option.label = category.name; list.append(option);
      }
    } catch { /* Категорию можно указать вручную, пока бот отключён. */ }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    data.enabled = form.elements.enabled.checked;
    data.delete_source = form.elements.delete_source.checked;
    data.attach_screenshot = form.elements.attach_screenshot.checked;
    for (const key of ['business_times', 'district_times']) data[key] = data[key].split(',').map(s => s.trim()).filter(Boolean);
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try { await api('/api/conflicts', data); toast('Настройки конфликтов сохранены.'); }
    catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  });
})();
