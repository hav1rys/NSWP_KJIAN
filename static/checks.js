(() => {
  const $ = id => document.getElementById(id);
  let state;
  function notice(text) { $('notice').textContent = text; $('notice').hidden = false; }
  async function request(path, data) {
    const response = await fetch(path, data === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrf },
      body: JSON.stringify(data)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Нет доступа или произошла ошибка.');
    return result;
  }
  const split = value => value.split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
  function field(parent, title, type, value) {
    const label = document.createElement('label'), input = document.createElement('input');
    label.textContent = title; input.type = type; input.value = value ?? '';
    if (type === 'number') { input.min = 0; input.max = 1000000000; input.step = 'any'; }
    label.append(input); parent.append(label); return input;
  }
  const rules = new Map();
  async function load() {
    state = await request('/api/checks');
    if (state.admin) {
      $('back').hidden = false; $('access-box').hidden = false;
      const a = state.access;
      for (const [id, key] of Object.entries({
        'review-roles':'review_roles', 'review-users':'reviewer_users',
        'config-roles':'configurator_roles', 'config-users':'configurator_users'
      })) $(id).value = a[key].join('\n');
      $('manage-guild').checked = a.allow_manage_guild;
      $('oauth-hint').textContent = state.oauth
        ? 'Вход сотрудников через Discord включён.'
        : 'Для входа сотрудников настрой DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET и DISCORD_REDIRECT_URI на хостинге.';
    }
    $('block-pending').checked = state.rules.block_pending;
    $('cooldown').value = state.rules.rejection_cooldown_hours;
    const root = $('field-rules'); root.replaceChildren(); rules.clear();
    for (const f of state.forms) {
      const title = document.createElement('h3'); title.textContent = f.label; root.append(title);
      for (const x of f.fields) {
        const key = f.id + ':' + x.id, rule = state.rules.field_rules[key] || {};
        const card = document.createElement('div'); card.className = 'field-card';
        const name = document.createElement('strong'); name.textContent = x.label; card.append(name);
        const min = field(card, 'Минимальное число', 'number', rule.min);
        const max = field(card, 'Максимальное число', 'number', rule.max);
        const domains = field(card, 'Разрешённые домены через запятую', 'text', (rule.domains || []).join(', '));
        domains.placeholder = 'imgur.com, yapx.ru';
        rules.set(key, { min, max, domains }); root.append(card);
      }
    }
  }
  $('save-access').onclick = async () => {
    try {
      await request('/api/checks/access', { review_roles: split($('review-roles').value),
        reviewer_users: split($('review-users').value), configurator_roles: split($('config-roles').value),
        configurator_users: split($('config-users').value), allow_manage_guild: $('manage-guild').checked });
      notice('Права сохранены.');
    } catch (e) { notice(e.message); }
  };
  $('save-rules').onclick = async () => {
    try {
      const field_rules = {};
      for (const [key, r] of rules) {
        const rule = {};
        if (r.min.value !== '') rule.min = Number(r.min.value);
        if (r.max.value !== '') rule.max = Number(r.max.value);
        if (r.domains.value.trim()) rule.domains = split(r.domains.value).map(x => x.toLowerCase());
        if (Object.keys(rule).length) field_rules[key] = rule;
      }
      await request('/api/checks/rules', { block_pending: $('block-pending').checked,
        rejection_cooldown_hours: Number($('cooldown').value), field_rules });
      notice('Правила сохранены.');
    } catch (e) { notice(e.message); }
  };
  $('logout').onclick = async () => {
    try { await request('/api/checks/logout', {}); location.href = '/login'; } catch (e) { notice(e.message); }
  };
  load().catch(e => notice(e.message));
})();
