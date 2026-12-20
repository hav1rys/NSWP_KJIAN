(() => {
  const $ = id => document.getElementById(id);
  let data, editing, limit = 100, addMode = 'member', loadPromise, liveTimer;
  const importRoles = new Set();
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  function button(text, fn, cls = 'secondary') {
    const b = el('button', text, cls); b.type = 'button'; b.onclick = fn; return b;
  }
  function options(select, items, selected = []) {
    select.replaceChildren();
    for (const [id, label] of items) {
      const option = el('option', label); option.value = id; option.selected = selected.includes(id); select.append(option);
    }
  }
  async function load(refresh = false) {
    if (loadPromise) { await loadPromise; return load(refresh); }
    loadPromise = performLoad(refresh);
    try { await loadPromise; } finally { loadPromise = null; }
  }
  async function performLoad(refresh) {
    data = await api('/api/roster' + (refresh ? '?refresh=1' : ''));
    const previous = $('import-form').value;
    options($('import-form'), data.forms.map(f => [f.id, f.label]), [previous || data.forms[0]?.id]);
    renderImportRoles();
    renderList();
    $('clear-roster').disabled = !data.members.length;
    $('restore-roster').hidden = !data.has_roster_backup;
  }
  function renderImportRoles() {
    if (!data) return;
    const root = $('import-roles'), query = $('import-role-search').value.trim().toLowerCase();
    const valid = new Set(data.roles.map(r => r.id));
    for (const id of importRoles) if (!valid.has(id)) importRoles.delete(id);
    root.replaceChildren();
    const roles = data.roles.filter(r => (r.name + ' ' + r.id).toLowerCase().includes(query));
    for (const r of roles) {
      const label = el('label', undefined, 'check-label'), input = el('input');
      input.type = 'checkbox'; input.checked = importRoles.has(r.id);
      input.onchange = () => {
        if (input.checked) importRoles.add(r.id); else importRoles.delete(r.id);
        $('import-selection').textContent = 'Выбрано ролей ' + importRoles.size;
      };
      label.append(input, document.createTextNode(r.name)); root.append(label);
    }
    if (!roles.length) root.append(el('p', 'Роли не найдены.', 'hint'));
    $('import-selection').textContent = 'Выбрано ролей ' + importRoles.size;
  }
  function renderList() {
    if (!data) return;
    const root = $('roster-list'), q = $('roster-filter').value.toLowerCase();
    root.replaceChildren();
    const rows = data.members.filter(m => [m.id, m.discord_name, ...Object.values(m.values),
      ...(m.discord_roles || []).map(r => r.name)].some(v => String(v || '').toLowerCase().includes(q)));
    root.append(el('p', 'Найдено уникальных участников ' + rows.length, 'hint'));
    for (const [group, title] of [
      ['leader', data.layout.leader_title], ['officer', data.layout.officer_title],
      ['fighter', data.layout.fighter_title], ['recruit', data.layout.recruit_title],
      ['member', data.layout.member_title], ['software', data.layout.software_title],
      ['missing', 'Нет на сервере']
    ]) {
      const members = rows.filter(m => m.groups.includes(group));
      if (!members.length) continue;
      const section = el('details', undefined, 'roster-group'); section.open = true;
      section.append(el('summary', title + ' · ' + members.length));
      for (const m of members.slice(0, limit)) {
        const card = el('div', undefined, 'roster-row'), info = el('div');
        info.append(el('strong', m.values.name || m.discord_name || m.values.nick || m.id),
          el('p', (m.values.nick ? m.values.nick + ' · ' : '') + m.id, 'hint'));
        const badges = el('div', undefined, 'role-chips');
        for (const r of m.discord_roles || []) badges.append(el('span', r.name, 'role-chip'));
        if (!badges.childNodes.length) badges.append(el('span', 'Нет ролей Discord', 'hint'));
        info.append(badges);
        card.append(info, button('Настроить', () => open(m.id))); section.append(card);
      }
      if (members.length > limit) section.append(button('Показать ещё', () => { limit += 100; renderList(); }));
      root.append(section);
    }
    if (!rows.length) root.append(el('p', 'Участников пока нет. Найди человека в Discord или используй импорт.', 'hint'));
  }
  async function open(id) {
    try {
      if (!data) await load();
      const profile = await api('/api/roster/' + id);
      const parts = (profile.nickname || '').split(' | ');
        editing = { ...profile, formId: profile.stored?.form_id || data.forms[0]?.id,
        values: { name: profile.stored?.values?.name || (parts.length > 1 ? parts.slice(1).join(' | ') : profile.nickname || profile.name),
          nick: parts.length > 1 ? parts[0] : '',
          ...profile.stored?.values } };
      if (!data.forms.some(f => f.id === editing.formId)) editing.formId = data.forms[0]?.id;
      editing.rank = profile.stored
        ? ['leader', 'officer', 'software', 'fighter', 'recruit'].find(rank =>
          rankRoles(rank).some(id => profile.roles.includes(id))) || 'member'
        : addMode;
      if (!profile.stored && addMode === 'software') editing.formId = data.forms.find(f => f.id === 'software')?.id || editing.formId;
      editing.values.__rank = editing.rank;
      editing.roles = data.roles.filter(r => profile.roles.includes(r.id) &&
        (data.forms.some(f => f.approved_roles.includes(r.id)) || managedRoles().includes(r.id))).map(r => r.id);
      if (!profile.stored) editing.roles = rolesForRank(editing.formId, editing.rank);
      renderEditor();
      $('member-editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) { toast(e.message); }
  }
  function renderEditor() {
    const root = $('member-editor'); root.hidden = false; root.replaceChildren();
    root.append(el('h2', 'Настройка · ' + editing.name), el('p', editing.username + ' · ' + editing.id, 'hint'));
    const rankLabel = el('label', 'Место в составе'), rank = el('select');
    options(rank, [['leader','Лидер'], ['officer','Офицер'], ['fighter','Боец'], ['recruit','Новобранец'],
      ['member','Участник'], ['software','Софтёр']], [editing.rank]);
    rank.onchange = () => {
      editing.rank = rank.value; editing.values.__rank = rank.value;
      const f = data.forms.find(x => x.id === (rank.value === 'software' ? 'software' : 'player'));
      if (f) editing.formId = f.id;
      editing.roles = rolesForRank(editing.formId, rank.value);
      renderEditor();
    };
    rankLabel.append(rank); root.append(rankLabel);
    const formLabel = el('label', 'Форма для ролей и ника'), form = el('select');
    options(form, data.forms.map(f => [f.id, f.label]), [editing.formId]);
    form.onchange = () => {
      editing.formId = form.value;
      editing.roles = rolesForRank(form.value, editing.rank);
      renderEditor();
    };
    formLabel.append(form); root.append(formLabel);
    const selected = data.forms.find(f => f.id === editing.formId);
    const visibleFields = [...(editing.rank === 'software'
      ? [{ id: 'name', label: 'Имя' }]
      : [{ id: 'name', label: 'Имя' }, { id: 'nick', label: 'Игровой ник' }, { id: 'uid', label: 'UID' }]),
      { id: 'extra_id', label: 'Дополнительный ID' }];
    for (const f of visibleFields) {
      const label = el('label', f.label), input = el('input');
      input.value = editing.values[f.id] || ''; input.maxLength = Math.min(f.max_length || 500, 1000);
      input.oninput = () => { editing.values[f.id] = input.value; };
      label.append(input); root.append(label);
    }
    const roleLabel = el('label', 'Роли клана'), roleSelect = el('select');
    roleSelect.multiple = true; roleSelect.size = 5;
    const allowed = new Set([...data.forms.flatMap(f => f.approved_roles), ...managedRoles()]);
    options(roleSelect, data.roles.filter(r => allowed.has(r.id)).map(r => [r.id, r.name]), editing.roles);
    roleSelect.onchange = () => { editing.roles = [...roleSelect.selectedOptions].map(o => o.value); };
    roleLabel.append(roleSelect); root.append(roleLabel);
    root.append(el('p', 'Текущий ник в Discord — ' + (editing.nickname || 'не задан'), 'hint'));
    const sync = el('input'); sync.type = 'checkbox'; sync.checked = true;
    const syncLabel = el('label', undefined, 'check-label');
    syncLabel.append(sync, document.createTextNode('Синхронизировать роли клана с выбором выше'));
    const nick = el('input'); nick.type = 'checkbox'; nick.checked = true;
    const nickLabel = el('label', undefined, 'check-label');
    nickLabel.append(nick, document.createTextNode('Применить шаблон ника ' + (selected?.nickname_template || '(пустой)')));
    root.append(syncLabel, nickLabel);
    const actions = el('div', undefined, 'actions');
    actions.append(button('Сохранить участника', async () => {
      if (sync.checked && !confirm('Синхронизировать роли клана? Другие роли останутся без изменений.')) return;
      try {
        await api('/api/roster/' + editing.id, { form_id: editing.formId, values: editing.values,
          roles: editing.roles, sync_roles: sync.checked, apply_nickname: nick.checked });
        root.hidden = true; editing = null; await load(); toast('Участник сохранён.');
      } catch (e) { toast(e.message); }
    }, 'primary'), button('Закрыть', () => { root.hidden = true; editing = null; }));
    if (editing.stored) actions.append(button('Убрать из списка', async () => {
      if (!confirm('Убрать из списка панели? Роли и ник в Discord сохранятся.')) return;
      try {
        await api('/api/roster/' + editing.id + '/remove', {});
        root.hidden = true; editing = null; await load(); toast('Участник убран из списка.');
      } catch (e) { toast(e.message); }
    }, 'danger'));
    root.append(actions);
  }
  function rankRoles(rank) {
    return data.layout[rank + '_roles'] || [];
  }
  function managedRoles() {
    return ['leader', 'officer', 'fighter', 'recruit', 'software', 'clan'].flatMap(rankRoles);
  }
  function rolesForRank(formId, rank) {
    const ranks = new Set(['leader', 'officer', 'fighter', 'recruit', 'software'].flatMap(rankRoles));
    const base = (data.forms.find(f => f.id === formId)?.approved_roles || []).filter(id => !ranks.has(id));
    const overlap = ['leader', 'officer'].includes(rank) && editing?.roles?.some(id => rankRoles('software').includes(id))
      ? rankRoles('software').filter(id => editing.roles.includes(id)) : [];
    return [...new Set([...base, ...rankRoles('clan'), ...rankRoles(rank), ...overlap])];
  }
  async function search() {
    try {
      const q = $('member-query').value.trim(), root = $('member-results');
      const result = await api('/api/roster/search?q=' + encodeURIComponent(q));
      root.replaceChildren();
      if (!result.members.length) root.append(el('p', 'Ничего не найдено.', 'hint'));
      for (const m of result.members) {
        const row = el('div', undefined, 'roster-row');
        row.append(el('span', m.name + ' · ' + m.username), button('Настроить', () => open(m.id)));
        root.append(row);
      }
    } catch (e) { toast(e.message); }
  }
  document.addEventListener('panel-page', async e => {
    if (e.detail !== 'roster') return;
    try { await load(); } catch (error) {
      $('roster-list').replaceChildren(el('p', error.message, 'hint')); toast(error.message);
    }
  });
  $('roster-filter').oninput = () => { limit = 100; renderList(); };
  $('refresh-roster').onclick = async () => {
    try { await load(true); toast('Роли и группы обновлены.'); } catch (e) { toast(e.message); }
  };
  $('clear-roster').onclick = async () => {
    if (!confirm('Удалить всех из списка состава? Роли и ники в Discord сохранятся. Опубликованный состав обновится.')) return;
    $('clear-roster').disabled = true;
    try {
      const result = await api('/api/roster/clear', {});
      await load(); toast('Удалено из списка ' + result.count);
    } catch (e) { toast(e.message); $('clear-roster').disabled = false; }
  };
  $('restore-roster').onclick = async () => {
    if (!confirm('Восстановить последний очищенный список? Новые записи сохранятся.')) return;
    $('restore-roster').disabled = true;
    try {
      const result = await api('/api/roster/restore', {});
      await load(); toast('Восстановлено ' + result.count);
    } catch (e) { toast(e.message); }
    finally { $('restore-roster').disabled = false; }
  };
  function startAdd(mode) {
    addMode = mode;
    $('add-by-id').hidden = false;
    $('add-id').value = '';
    $('add-id').focus();
  }
  $('add-member').onclick = () => startAdd('member');
  $('add-software').onclick = () => startAdd('software');
  function openAdd() {
    const id = $('add-id').value.trim();
    if (!/^\d{17,20}$/.test(id)) return toast('Укажи Discord ID.');
    open(id);
  }
  $('open-add').onclick = openAdd;
  $('add-id').onkeydown = e => { if (e.key === 'Enter') openAdd(); };
  $('exclude-member').onclick = async () => {
    const id = $('exclude-id').value.trim();
    if (!/^\d{17,20}$/.test(id)) return toast('Укажи Discord ID.');
    if (!confirm('Исключить из состава и снять роли клана?')) return;
    try { await api('/api/roster/' + id + '/exclude', {}); $('exclude-id').value = ''; await load(); toast('Участник исключён.'); }
    catch (e) { toast(e.message); }
  };
  $('member-search').onclick = search;
  $('member-query').onkeydown = e => { if (e.key === 'Enter') search(); };
  $('import-role-search').oninput = renderImportRoles;
  $('import-members').onclick = async () => {
    const roles = [...importRoles], form_id = $('import-form').value;
    if (!roles.length) return toast('Выбери роли для импорта.');
    const button = $('import-members'), status = $('import-result');
    button.disabled = true; status.textContent = 'Получаю участников Discord…';
    try {
      const result = await api('/api/roster/import', { roles, form_id });
      status.textContent = 'Проверено ' + result.scanned + '. С выбранными ролями ' + result.matched +
        '. Добавлено ' + result.count + ', уже в составе ' + result.already +
        (result.restored ? ' (восстановлено из скрытых ' + result.restored + ')' : '') + '.';
      if (!result.matched) status.textContent += ' Проверь роли и сервер, к которому подключён бот.';
      else if (!result.count) status.textContent += ' Для обновления сообщения используй публикацию состава.';
      await load(); toast('Добавлено участников ' + result.count);
    } catch (e) { status.textContent = e.message; toast(e.message); }
    finally { button.disabled = false; }
  };
  const events = new EventSource('/api/roster/events');
  const scheduleReload = () => {
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => load().catch(error => toast(error.message)), 700);
  };
  let connected = false;
  events.addEventListener('open', () => { if (connected) scheduleReload(); connected = true; });
  events.addEventListener('roster', scheduleReload);
  window.addEventListener('pagehide', () => { events.close(); clearTimeout(liveTimer); });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
})();
