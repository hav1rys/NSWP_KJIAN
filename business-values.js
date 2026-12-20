export const tierNames = ['Обычные', 'Средние', 'Крупные'];
export const tierKeys = ['low', 'mid', 'high'];
export const businessCategories = [...tierKeys, 'district', 'unknown'];
export const districtNames = ['Дастбоу', 'Ривертаун', 'Редстоун', 'Фэйрфилд', 'Фоллрок',
  'Хайлендс', 'Лонфорд', 'Раствейл', 'Эль-Песо', 'Каскадас'];
const catalogGroups = [
  [['Кафе Ocean Breeze', 'Санни-Бич'], ['Кафе Rusty Burgers', 'Даунтаун'],
    ['Аптека № 1', 'Санни-Бич'], ['Аптека № 2', 'Даунтаун'],
    ['Минимаркет № 1', 'Санни-Бич'], ['Минимаркет · север', 'Даунтаун'],
    ['Минимаркет · центр', 'Даунтаун'], ['Оружейный магазин · Запад', 'Санни-Бич'],
    ['Оружейный магазин · Восток', 'Даунтаун'], ['Магазин экипировки · Запад', 'Санни-Бич'],
    ['Магазин экипировки · Восток', 'Даунтаун'], ['Отель Seasons', 'Санни-Бич'], ['Отель Reef', 'Санни-Бич'],
    ['Магазин электроники № 1', 'Санни-Бич'], ['Магазин электроники № 2', 'Даунтаун']],
  [['Автозаправка', 'Даунтаун'], ['Стрип-клуб', 'Санни-Бич'],
    ['Ювелирный магазин · Запад', 'Санни-Бич'], ['Ювелирный магазин · Восток', 'Даунтаун']],
  [['Банк Лути-Бей', 'Даунтаун'], ['Арт-галерея', 'Парксайд'], ['Гранд-отель', 'Санни-Бич']]
];
export const businessCatalog = [
  ...catalogGroups.flatMap((group, i) => group.map(([name, city]) => ({ name, tier: tierKeys[i], city }))),
  ...districtNames.map(name => ({ name, tier: 'district', city: '' }))
];
const patterns = [
  /кафе|аптек|мини[\s-]*маркет|оружейн[а-яё]*\s+магазин|магазин[а-яё]*\s+(?:снаряжени|экипировк|электроник)|отел[ьяею]/iu,
  /заправк|стрип[\s-]*клуб|ювелирн/iu,
  /банк|галере|гранд[\s-]*отел/iu
];
export function businessKey(name) {
  return String(name).normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(/[\s-]+/g, ' ').trim();
}
export function businessTier(name) {
  const key = businessKey(name);
  if (districtNames.some(n => businessKey(n) === key)) return 'district';
  for (const index of [2, 1, 0]) if (patterns[index].test(key)) return tierKeys[index];
  return 'unknown';
}
export function applyResult(kind, result) {
  if (result === 'win') return 'add';
  return kind === 'defense' ? 'remove' : 'keep';
}
export function totals(rows, values) {
  return tierKeys.map((tier, i) => {
    const count = rows.filter(r => r.tier === tier).length;
    return { tier, count, amount: count * values[i] };
  });
}
