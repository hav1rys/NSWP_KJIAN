export function softwareRoleIds(cfg) {
  return cfg.roster_layout?.software_roles ?? [...new Set(['1583109520174088313',
    ...(cfg.forms.find(f => f.id === 'software')?.approved_roles || [])])];
}

export function rosterGroups(entry, roleIds, layout) {
  const has = ids => (ids || []).some(id => roleIds.has(id));
  const rank = entry.values?.__rank;
  const software = has(layout.software_roles) || rank === 'software' ||
    (!rank && entry.form_id === 'software');
  const position = has(layout.leader_roles) ? 'leader' : has(layout.officer_roles) ? 'officer'
    : rank === 'leader' || rank === 'officer' ? rank : software ? null : 'member';
  return [...(position ? [position] : []), ...(software ? ['software'] : [])];
}
