export const tierNames = ['Обычные', 'Средние', 'Крупные'];
export const tierKeys = ['low', 'mid', 'high'];
const patterns = [
  /кафе|аптек|мини[\s-]*маркет|оружейн[а-яё]*\s+магазин|магазин[а-яё]*\s+(?:снаряжени|электроник)|отел[ьяею]/iu,
  /заправк|стрип[\s-]*клуб|ювелирн/iu,
  /банк|галере|гранд[\s-]*отел/iu
];
export function businessKey(name) {
  return String(name).normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(/[\s-]+/g, ' ').trim();
}
export function businessTier(name) {
  const key = businessKey(name);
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
