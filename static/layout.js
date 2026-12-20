(() => {
  const $ = id => document.getElementById(id);
  let state, resources;
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  function button(text, fn, cls = 'secondary') {
    const b = el('button', text, cls); b.type = 'button'; b.onclick = fn; return b;
  }
  function field(parent, label, value, max, change, multiline = false) {
    const wrap = el('label', label), input = el(multiline ? 'textarea' : 'input');
    input.value = value || ''; input.maxLength = max; input.oninput = () => change(input.value);
    wrap.append(input); parent.append(wrap); return input;
  }
  function fill(select, rows, selected) {
    select.replaceChildren();
    for (const [id, name] of rows) {
      const option = el('option', name); option.value = id; option.selected = selected.includes(id); select.append(option);
    }
  }
  function responsibilities() {
    const root = $('responsibility-list'); root.replaceChildren();
    state.responsibilities.forEach((r, index) => {
      const card = el('div', undefined, 'field-card');
      field(card, 'За что отвечает, необязательно', r.title, 100, v => { r.title = v; });
      const text = field(card, 'Текст и упоминания', r.text, 1500, v => { r.text = v; }, true);
      const role = el('select');
      fill(role, [['', 'Выбери роль Discord'], ...resources.roles.map(x => [x.id, x.name])], ['']);
      const label = el('label', 'Вставить упоминание роли'); label.append(role); card.append(label);
      const user = field(card, 'ID пользователя для упоминания', '', 20, () => {});
      function insert(value) {
        const start = text.selectionStart, end = text.selectionEnd;
        text.setRangeText(value, start, end, 'end'); r.text = text.value; text.focus();
      }
      const actions = el('div', undefined, 'actions');
      actions.append(button('Вставить роль', () => { if (role.value) insert('<@&' + role.value + '>'); }),
        button('Вставить пользователя', () => {
          if (!/^\d{17,20}$/.test(user.value.trim())) return toast('Укажи ID пользователя.');
          insert('<@' + user.value.trim() + '>');
        }));
      if (index > 0) actions.append(button('↑', () => {
        [state.responsibilities[index - 1], state.responsibilities[index]] =
          [state.responsibilities[index], state.responsibilities[index - 1]]; responsibilities();
      }));
      actions.append(button('Удалить', () => { state.responsibilities.splice(index, 1); responsibilities(); }, 'danger'));
      card.append(actions); root.append(card);
    });
  }
  async function load() {
    if (state) return;
    [state, resources] = await Promise.all([api('/api/roster/layout'), api('/api/resources')]);
    fill($('layout-channel'), resources.channels.filter(c => c.type === 0).map(c => [c.id, c.name]), [state.channel]);
    fill($('leader-roles'), resources.roles.map(r => [r.id, r.name]), state.leader_roles);
    fill($('officer-roles'), resources.roles.map(r => [r.id, r.name]), state.officer_roles);
    fill($('software-roles'), resources.roles.map(r => [r.id, r.name]), state.software_roles);
    for (const [id, key] of [['fighter-roles','fighter_roles'], ['recruit-roles','recruit_roles'], ['clan-roles','clan_roles']]) {
      fill($(id), resources.roles.map(r => [r.id, r.name]), state[key]);
      $(id).onchange = e => { state[key] = [...e.target.selectedOptions].map(o => o.value); };
    }
    $('layout-channel').onchange = e => { state.channel = e.target.value; };
    $('leader-roles').onchange = e => { state.leader_roles = [...e.target.selectedOptions].map(o => o.value); };
    $('officer-roles').onchange = e => { state.officer_roles = [...e.target.selectedOptions].map(o => o.value); };
    $('software-roles').onchange = e => { state.software_roles = [...e.target.selectedOptions].map(o => o.value); };
    for (const [id, key] of Object.entries({
      'layout-title':'title', 'layout-color':'color', 'leader-title':'leader_title',
      'officer-title':'officer_title', 'member-title':'member_title', 'software-title':'software_title',
      'fighter-title':'fighter_title', 'recruit-title':'recruit_title',
      'responsibility-title':'responsibility_title'
    })) {
      $(id).value = state[key]; $(id).oninput = () => { state[key] = $(id).value; };
    }
    responsibilities();
  }
  async function save() { await api('/api/roster/layout', state); }
  $('suggest-rank-roles').onclick = () => {
    if (!state || !resources) return;
    const normalize = name => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const names = { leader: 'лидер', officer: 'офицер', fighter: 'боец',
      recruit: 'новобранец', clan: 'соклановец', software: 'читер' };
    let found = 0;
    for (const [key, name] of Object.entries(names)) {
      const exact = resources.roles.filter(r => normalize(r.name) === name);
      const matches = key === 'software' && resources.roles.some(r => r.id === '1583109520174088313')
        ? resources.roles.filter(r => r.id === '1583109520174088313')
        : exact.length ? exact : key === 'software' ? resources.roles.filter(r => normalize(r.name).startsWith(name)) : [];
      if (matches.length !== 1) continue;
      state[key + '_roles'] = [matches[0].id];
      fill($(key + '-roles'), resources.roles.map(r => [r.id, r.name]), state[key + '_roles']);
      found++;
    }
    toast('Подставлено групп ' + found + '. Проверь роли и сохрани оформление.');
  };
  function preview(embeds) {
    const root = $('layout-preview'); root.replaceChildren();
    for (const embed of embeds) {
      const card = el('div', undefined, 'discord-preview embed-preview');
      card.style.borderLeftColor = '#' + embed.color.toString(16).padStart(6, '0');
      card.append(el('strong', embed.title));
      if (embed.description) card.append(el('pre', embed.description));
      const fields = el('div', undefined, 'embed-fields');
      for (const f of embed.fields || []) {
        const col = el('div'); col.append(el('strong', f.name), el('pre', f.value)); fields.append(col);
      }
      card.append(fields); root.append(card);
    }
  }
  document.addEventListener('panel-page', async e => {
    if (e.detail !== 'roster') return;
    try { await load(); } catch (error) { toast(error.message); }
  });
  $('add-responsibility').onclick = () => {
    if (!state) return;
    if (state.responsibilities.length >= 30) return toast('Максимум 30 ответственностей.');
    state.responsibilities.push({ title: '', text: '' }); responsibilities();
  };
  $('save-layout').onclick = async () => {
    try { if (state) { await save(); toast('Оформление сохранено.'); } } catch (e) { toast(e.message); }
  };
  $('preview-layout').onclick = async () => {
    try {
      if (!state) return;
      await save(); const result = await api('/api/roster/preview', {}); preview(result.embeds);
      toast('Оформление сохранено. Предпросмотр готов.');
    } catch (e) { toast(e.message); }
  };
  $('publish-layout').onclick = async () => {
    try {
      if (!state || !confirm('Опубликовать или обновить эмбед состава в выбранном канале?')) return;
      await save(); const result = await api('/api/roster/publish', {});
      toast('Опубликовано эмбедов ' + result.count);
    } catch (e) { toast(e.message); }
  };
})();
