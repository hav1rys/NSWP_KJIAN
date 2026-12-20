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
  result.conflict_settings = {
    enabled: true, channel: '1571878828668751912', category: '1584263650343129118', time_role: '',
    timezone: 'Europe/Moscow', voice_template: '🎨 ┃ {name} | {format}', delete_source: true,
    mention_role: '1571878081961132123', default_type: 'attack', attach_screenshot: false,
    business_times: ['03:30', '07:30', '11:30', '15:30', '19:30', '23:30'], district_times: ['21:00'],
    ...base.conflict_settings
  };
  if (base.conflict_settings?.category_version !== 1) result.conflict_settings.category = '1584263650343129118';
  result.conflict_settings.category_version = 1;
  result.business_settings = {
    channel: '1584264631931772978', values: [250000, 500000, 900000],
    stakes: [50000, 100000, 200000], ...base.business_settings
  };
  result.activity_settings = {
    audit_channel: '1571877107594956895', losses_channel: '1584298812543869118',
    opponents_channel: '1584299199267082420', ...base.activity_settings
  };
  result.forms = result.forms.map(f => ({
    ...f,
    approved_roles: f.approved_roles ?? (base.approved_role ? [base.approved_role] : []),
    nickname_template: f.nickname_template ?? (f.id === 'software' ? '{name}' :
      f.id === 'player' ? '{nick} | {name}' : '')
  }));
  return result;
}
