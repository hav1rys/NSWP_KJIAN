(() => {
  const settingsForm = document.querySelector('#business-settings'), addForm = document.querySelector('#business-add');
  if (!settingsForm || !addForm) return;
  const keys = ['low', 'mid', 'high'], labels = ['Обычные', 'Средние', 'Крупные'];
  const list = document.querySelector('#business-list'), valuesBox = document.querySelector('#business-values');
  const money = n => new Intl.NumberFormat('ru-RU').format(n) + ' $';
  let rows = [], settings, editing = '';
  function drawSettings() {
    settingsForm.elements.channel.value = settings.channel;
    valuesBox.replaceChildren();
    keys.forEach((key, index) => {
      const title = document.createElement('h3'); title.textContent = labels[index]; valuesBox.append(title);
      for (const [prefix, label] of [['value', 'Выплата за объект'], ['stake', 'Минимальная ставка']]) {
        const wrapper = document.createElement('label'), input = document.createElement('input');
        wrapper.textContent = label; input.type = 'number'; input.min = '0'; input.max = '1000000000';
        input.required = true; input.name = prefix + index;
        input.value = (prefix === 'value' ? settings.values : settings.stakes)[index];
        wrapper.append(input); valuesBox.append(wrapper);
      }
    });
  }
  function drawRows() {
    list.replaceChildren();
    let total = 0;
    keys.forEach((key, i) => { total += rows.filter(r => r.tier === key).length * settings.values[i]; });
    const unknown = rows.filter(r => r.tier === 'unknown').length;
    document.querySelector('#business-total').textContent = 'Итого за одну выплату: ' + money(total) +
      (unknown ? ' · Без категории: ' + unknown : '');
    for (const row of rows) {
      const line = document.createElement('div'); line.className = 'actions';
      const name = document.createElement('span'); name.textContent = row.name + ' · ' + (labels[keys.indexOf(row.tier)] || 'Без категории');
      const edit = document.createElement('button'); edit.className = 'secondary'; edit.textContent = 'Изменить';
      edit.onclick = () => { editing = row.name_key; addForm.elements.name.value = row.name; addForm.elements.tier.value = row.tier; addForm.elements.name.focus(); };
      const remove = document.createElement('button'); remove.className = 'secondary'; remove.textContent = 'Удалить';
      remove.onclick = async () => {
        if (!confirm('Удалить «' + row.name + '» из списка?')) return;
        try { await api('/api/businesses/remove', { key: row.name_key }); await load(); toast('Объект удалён.'); }
        catch (error) { toast(error.message); }
      };
      line.append(name, edit, remove); list.append(line);
    }
  }
  async function load() {
    const data = await api('/api/businesses');
    rows = data.rows; settings = data.settings; drawSettings(); drawRows();
  }
  document.addEventListener('DOMContentLoaded', () => load().catch(error => toast(error.message)));
  settingsForm.addEventListener('submit', async event => {
    event.preventDefault();
    const data = { channel: settingsForm.elements.channel.value.trim(),
      values: keys.map((_, i) => Number(settingsForm.elements['value' + i].value)),
      stakes: keys.map((_, i) => Number(settingsForm.elements['stake' + i].value)) };
    try { await api('/api/businesses/settings', data); await load(); toast('Суммы сохранены.'); }
    catch (error) { toast(error.message); }
  });
  addForm.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await api('/api/businesses/set', { name: addForm.elements.name.value, tier: addForm.elements.tier.value, previous: editing });
      editing = ''; addForm.reset(); await load(); toast('Объект сохранён.');
    } catch (error) { toast(error.message); }
  });
  document.querySelector('#business-publish').onclick = async () => {
    try { await api('/api/businesses/publish', {}); toast('Сводка обновлена в Discord.'); }
    catch (error) { toast(error.message); }
  };
})();
