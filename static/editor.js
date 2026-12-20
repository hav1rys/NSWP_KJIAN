(() => {
  const $ = id => document.getElementById(id);
  let state, selected = 0, loaded = false, resourceData, dirty = false;
  const uid = () => crypto.randomUUID();
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  function button(text, fn, cls = 'secondary') {
    const b = el('button', text, cls);
    b.type = 'button'; b.onclick = fn;
    return b;
  }
  function input(parent, label, value, max, change, type = 'text') {
    const wrap = el('label', label), field = el('input');
    field.type = type; field.value = value ?? '';
    if (max) field.maxLength = max;
    field.oninput = () => change(field.value);
    wrap.append(field); parent.append(wrap);
    return field;
  }
  function check(parent, label, value, change) {
    const wrap = el('label', undefined, 'check-label'), box = el('input');
    box.type = 'checkbox'; box.checked = value;
    box.onchange = () => change(box.checked);
    wrap.append(box, document.createTextNode(label)); parent.append(wrap);
  }
  function normalize() {
    state.forms.forEach(f => f.fields.forEach(x => {
      x.max_length ||= 500; x.required ??= true; x.paragraph ??= false;
    }));
  }
  async function load() {
    if (loaded) return;
    state = await api('/api/features'); normalize(); loaded = true;
    for (const [id, key] of Object.entries({
      'panel-title':'panel_title', 'panel-description':'panel_description',
      'application-channel':'application_channel', 'review-channel':'review_channel', 'members-channel':'members_channel'
    })) {
      if (!$(id)) continue;
      $(id).value = state[key] || '';
      $(id).oninput = () => { state[key] = $(id).value.trim(); dirty = true; preview(); };
    }
    if ($('block-pending')) {
      $('block-pending').checked = state.block_pending;
      $('block-pending').onchange = () => { state.block_pending = $('block-pending').checked; };
      $('cooldown').value = state.rejection_cooldown_hours;
      $('cooldown').oninput = () => { state.rejection_cooldown_hours = Number($('cooldown').value); };
      rolePicker($('review-role-picker'), state.review_roles);
    }
    renderForms(); renderHubs(); preview();
  }
  function preview() {
    if (!state || !$('panel-preview')) return;
    const root = $('panel-preview');
    root.replaceChildren(el('strong', state.panel_title), el('p', state.panel_description));
    const buttons = el('div', undefined, 'actions');
    state.forms.forEach(f => buttons.append(el('span', f.label || 'Форма', 'preview-button')));
    root.append(buttons);
  }
  async function refreshResources(refresh = false) {
    try {
      resourceData = await api('/api/resources' + (refresh ? '?refresh=1' : ''));
      for (const [id, types] of Object.entries({
        'text-channels':[0], 'voice-channels':[2], 'categories':[4]
      })) {
        const list = $(id); list.replaceChildren();
        resourceData.channels.filter(c => types.includes(c.type)).forEach(c => {
          const option = el('option'); option.value = c.id; option.label = c.name; list.append(option);
        });
      }
      $('guild-roles').replaceChildren();
      resourceData.roles.forEach(r => {
        const option = el('option'); option.value = r.id; option.label = r.name; $('guild-roles').append(option);
      });
      document.querySelectorAll('.role-picker').forEach(p => p.refreshRoles());
    } catch { /* ID can still be entered manually while the bot is offline. */ }
  }
  function rolePicker(parent, selectedRoles) {
    parent.replaceChildren();
    const root = el('div', undefined, 'role-picker');
    const chips = el('div', undefined, 'role-chips');
    const details = el('details'), summary = el('summary', 'Выбрать роли');
    const search = el('input'); search.placeholder = 'Поиск роли Discord';
    const list = el('div', undefined, 'role-options');
    details.append(summary, search, list); root.append(chips, details); parent.append(root);
    function render() {
      chips.replaceChildren(); list.replaceChildren();
      const roles = resourceData?.roles || [];
      for (const id of selectedRoles) {
        const chip = button((roles.find(r => r.id === id)?.name || id) + ' ×', () => {
          selectedRoles.splice(selectedRoles.indexOf(id), 1); render(); preview();
        }, 'role-chip');
        chips.append(chip);
      }
      if (!roles.length) list.append(el('p', 'Подключи бота к Discord и обнови роли.', 'hint'));
      for (const role of roles.filter(r => r.name.toLowerCase().includes(search.value.toLowerCase()))) {
        check(list, role.name, selectedRoles.includes(role.id), on => {
          if (on && !selectedRoles.includes(role.id)) selectedRoles.push(role.id);
          if (!on) selectedRoles.splice(selectedRoles.indexOf(role.id), 1);
          render();
        });
      }
    }
    search.oninput = render; root.refreshRoles = render; render();
  }
  function renderForms() {
    if (!$('form-tabs')) return;
    const tabs = $('form-tabs'), editor = $('form-editor');
    tabs.replaceChildren(); editor.replaceChildren();
    selected = Math.min(selected, state.forms.length - 1);
    state.forms.forEach((f, index) => {
      tabs.append(button(f.label || 'Форма', () => { selected = index; renderForms(); },
        index === selected ? 'primary' : 'secondary'));
    });
    preview();
    const f = state.forms[selected];
    if (!f) return;
    input(editor, 'Текст кнопки', f.label, 80, v => { f.label = v; });
    input(editor, 'Заголовок формы', f.title, 45, v => { f.title = v; });
    const roleLabel = el('div', undefined, 'field-card');
    roleLabel.append(el('strong', 'Роли после одобрения'));
    f.approved_roles ||= [];
    rolePicker(roleLabel, f.approved_roles); editor.append(roleLabel);
    input(editor, 'Шаблон ника после одобрения', f.nickname_template || '', 100, v => { f.nickname_template = v; });
    editor.append(el('p', 'Примеры: {name}, {nick} | {name}. Пустой шаблон оставляет ник без изменений.', 'hint'));
    const heading = el('div', undefined, 'section-title');
    heading.append(el('h3', 'Вопросы'), button('+ Вопрос', () => {
      if (f.fields.length >= 5) return toast('Максимум 5 вопросов.');
      f.fields.push({ id: uid(), label: 'Новый вопрос', required: true, max_length: 500 });
      renderForms();
    }));
    editor.append(heading);
    f.fields.forEach((x, index) => {
      const card = el('div', undefined, 'field-card');
      card.append(el('strong', 'Вопрос ' + (index + 1)));
      input(card, 'Название', x.label, 45, v => { x.label = v; });
      input(card, 'Подсказка', x.placeholder, 100, v => { x.placeholder = v; });
      const line = el('div', undefined, 'actions');
      check(line, 'Обязательный', x.required, v => { x.required = v; });
      check(line, 'Длинный ответ', x.paragraph, v => { x.paragraph = v; });
      card.append(line);
      const max = input(card, 'Максимум символов', x.max_length, 4, v => { x.max_length = Number(v); }, 'number');
      max.min = 1; max.max = 1000;
      const validationLabel = el('label', 'Проверка ответа'), validation = el('select');
      for (const [value, title] of [['text','Любой текст'], ['number','Число'], ['url','Ссылка']]) {
        const option = el('option', title); option.value = value; validation.append(option);
      }
      validation.value = x.validation || 'text';
      validation.onchange = () => { x.validation = validation.value; };
      validationLabel.append(validation); card.append(validationLabel);
      x.rule ||= {};
      const rule = x.rule;
      const min = input(card, 'Минимальное число', rule.min ?? '', null, v => {
        if (v === '') delete rule.min; else rule.min = Number(v);
      }, 'number');
      min.min = 0;
      const maxRule = input(card, 'Максимальное число', rule.max ?? '', null, v => {
        if (v === '') delete rule.max; else rule.max = Number(v);
      }, 'number');
      maxRule.min = 0;
      input(card, 'Разрешённые домены через запятую', (rule.domains || []).join(', '), 1000, v => {
        rule.domains = v.split(',').map(d => d.trim().toLowerCase()).filter(Boolean);
      });
      const actions = el('div', undefined, 'actions');
      if (index > 0) actions.append(button('↑', () => {
        [f.fields[index - 1], f.fields[index]] = [f.fields[index], f.fields[index - 1]]; renderForms();
      }));
      actions.append(button('Удалить вопрос', () => {
        if (f.fields.length <= 1) return toast('Оставь хотя бы один вопрос.');
        f.fields.splice(index, 1); renderForms();
      }, 'danger'));
      card.append(actions); editor.append(card);
    });
    editor.append(button('Удалить форму', () => {
      if (state.forms.length <= 1) return toast('Оставь хотя бы одну форму.');
      if (!confirm('Удалить эту форму? Старые кнопки перестанут её открывать.')) return;
      state.forms.splice(selected, 1); selected = Math.max(0, selected - 1); renderForms();
    }, 'danger'));
  }
  function renderHubs() {
    if (!$('hub-editor')) return;
    const root = $('hub-editor'); root.replaceChildren();
    if (!state.voice_hubs.length) {
      root.append(el('div', 'Входных войсов пока нет. Добавь существующий или создай новый ниже.', 'note'));
    }
    state.voice_hubs.forEach((h, index) => {
      const card = el('div', undefined, 'box');
      const title = el('div', undefined, 'section-title');
      const name = resourceData?.channels.find(c => c.id === h.id)?.name || h.id;
      title.append(el('h2', name), button('Убрать', () => { state.voice_hubs.splice(index, 1); renderHubs(); }, 'danger'));
      card.append(title);
      const lobby = resourceData?.channels.find(c => c.id === h.id);
      const categoryName = id => resourceData?.channels.find(c => c.id === id)?.name || id;
      card.append(el('p', 'Категория входного канала — ' +
        (lobby ? (lobby.parent ? categoryName(lobby.parent) : 'без категории') : 'нет данных'), 'hint'));
      const categoryLabel = el('label', 'Категория личных каналов');
      const category = el('select');
      const choices = [['', 'Как у входного канала'], ['none', 'Без категории']];
      (resourceData?.channels || []).filter(c => c.type === 4).forEach(c => choices.push([c.id, c.name]));
      if (h.category_id && !choices.some(([id]) => id === h.category_id)) choices.push([h.category_id, h.category_id]);
      for (const [id, label] of choices) {
        const option = el('option', label); option.value = id; category.append(option);
      }
      category.value = h.category_id || '';
      category.onchange = () => { h.category_id = category.value; };
      categoryLabel.append(category); card.append(categoryLabel);
      input(card, 'Шаблон имени личного канала', h.template, 100, v => { h.template = v; });
      card.append(el('p', '{user} — отображаемое имя, {username} — имя аккаунта.', 'hint'));
      const limit = input(card, 'Лимит участников, 0 — без лимита', h.limit, 2, v => { h.limit = Number(v); }, 'number');
      limit.min = 0; limit.max = 99;
      check(card, 'Отправлять владельцу кнопки управления', h.controls !== false, v => { h.controls = v; });
      root.append(card);
    });
  }
  async function save() {
    await api('/api/features', state);
    dirty = false;
    preview();
    toast('Настройки сохранены.');
    await refreshState(true);
  }
  document.addEventListener('input', e => {
    if (e.target.closest('#forms, #voices')) dirty = true;
  });
  document.addEventListener('change', e => {
    if (e.target.closest('#forms, #voices')) dirty = true;
  });
  document.addEventListener('click', e => {
    if (e.target.closest('#form-editor button, #add-form, #hub-editor button, #add-hub')) dirty = true;
  });
  window.addEventListener('beforeunload', e => {
    if (dirty) { e.preventDefault(); e.returnValue = ''; }
  });
  document.addEventListener('panel-page', async e => {
    if (!['forms', 'voices'].includes(e.detail)) return;
    try { await load(); await refreshResources(); if (e.detail === 'voices') renderHubs(); }
    catch (error) { toast(error.message); }
  });
  if ($('add-form')) $('add-form').onclick = () => {
    if (!state) return;
    if (state.forms.length >= 5) return toast('Максимум 5 форм.');
    state.forms.push({ id: uid(), label: 'Новая форма', title: 'Новая форма', approved_roles: [], nickname_template: '',
      fields: [{ id: 'name', label: 'Имя', required: true, max_length: 80 }] });
    selected = state.forms.length - 1; renderForms();
  };
  if ($('refresh-roles')) $('refresh-roles').onclick = async () => {
    await refreshResources(true);
    toast(resourceData ? 'Роли Discord обновлены.' : 'Бот недоступен. Проверь подключение.');
  };
  const saveClick = async () => {
    try { if (state) await save(); } catch (error) { toast(error.message); }
  };
  if ($('save-features')) $('save-features').onclick = saveClick;
  if ($('save-voices')) $('save-voices').onclick = saveClick;
  if ($('publish')) $('publish').onclick = async () => {
    try {
      if (!state) return;
      await save();
      await api('/api/publish', {});
      toast('Панель заявок опубликована или обновлена.');
    } catch (error) { toast(error.message); }
  };
  if ($('add-hub')) $('add-hub').onclick = () => {
    if (!state) return;
    const id = $('existing-hub').value.trim();
    if (!/^\d{17,20}$/.test(id)) return toast('Укажи ID войса.');
    if (state.voice_hubs.some(h => h.id === id)) return toast('Этот канал уже добавлен.');
    state.voice_hubs.push({ id, template: '🔊 {user}', limit: 0, controls: true });
    $('existing-hub').value = ''; renderHubs(); toast('Канал добавлен. Сохрани настройки.');
  };
  if ($('create-hub')) $('create-hub').onclick = async () => {
    try {
      if (!state) return;
      const name = $('new-hub-name').value.trim();
      if (!name) return toast('Укажи название канала.');
      // Save current edits before creating the channel on Discord.
      await save();
      const result = await api('/api/lobbies', { name, parent: $('hub-parent').value.trim() });
      state.voice_hubs.push({ id: result.channel.id, template: '🔊 {user}', limit: 0, controls: true });
      $('new-hub-name').value = ''; renderHubs(); refreshResources(); toast('Входной канал создан.');
    } catch (error) { toast(error.message); }
  };
})();
