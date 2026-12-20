export const defaultForms = [
  { id: 'player', label: 'Заявка в клан', title: 'Заявка в клан', fields: [
    { id: 'name', label: 'Имя' }, { id: 'nick', label: 'Игровой ник' },
    { id: 'uid', label: 'UID', placeholder: 'Esc → справа вверху под ником' },
    { id: 'hours', label: 'Количество часов', validation: 'number' }, { id: 'frequency', label: 'Как часто играешь' }
  ] },
  { id: 'software', label: 'Заявка софтера', title: 'Заявка софтера', fields: [
    { id: 'name', label: 'Имя' }, { id: 'hours', label: 'Количество часов', validation: 'number' },
    { id: 'frequency', label: 'Как часто играешь' },
    { id: 'screenshot', label: 'Ссылка на скриншот', placeholder: 'Загрузи на Imgur или Япикс', validation: 'url' }
  ] }
];
export function features(base) {
  const result = {
    forms: defaultForms,
    panel_title: 'Заявки в клан',
    panel_description: 'Выбери нужную форму заявки.',
    reviewer_role: '', approved_role: '',
    checks: { review_roles: [], reviewer_users: [], configurator_roles: [], configurator_users: [],
      allow_manage_guild: true, block_pending: true, rejection_cooldown_hours: 0, field_rules: {} },
    voice_hubs: base.voice_lobby ? [{ id: base.voice_lobby, template: '🔊 {user}', limit: 0, controls: true }] : [],
    ...base
  };
  result.forms = result.forms.map(f => ({
    ...f,
    approved_roles: f.approved_roles ?? (base.approved_role ? [base.approved_role] : []),
    nickname_template: f.nickname_template ?? (f.id === 'software' ? '{name}' :
      f.id === 'player' ? '{nick} | {name}' : '')
  }));
  return result;
}
