export function softwareRoleIds(cfg) {
  // Older layouts included approval roles, which may be shared by the whole clan.
  return cfg.roster_layout?.software_role_version === 2
    ? cfg.roster_layout.software_roles || [] : ['1583109520174088313'];
}

export function rosterGroups(entry, roleIds, layout) {
  const has = ids => (ids || []).some(id => roleIds.has(id));
  const software = has(layout.software_roles);
  const position = has(layout.leader_roles) ? 'leader' : has(layout.officer_roles) ? 'officer'
    : software ? null : has(layout.fighter_roles) ? 'fighter' : has(layout.recruit_roles) ? 'recruit' : 'member';
  return [...(position ? [position] : []), ...(software ? ['software'] : [])];
}

export const rosterGroupOrder = ['leader', 'officer', 'fighter', 'recruit', 'member', 'software'];
export function clanManagedRoles(cfg) {
  const l = cfg.roster_layout || {};
  return [...new Set([...(l.leader_roles || []), ...(l.officer_roles || []), ...softwareRoleIds(cfg),
    ...(l.fighter_roles || []), ...(l.recruit_roles || []), ...(l.clan_roles || [])])];
}
export function admissionRoles(cfg, form) {
  return [...new Set([...(form?.approved_roles || []), ...(cfg.roster_layout?.clan_roles || []),
    ...(form?.id === 'software' ? softwareRoleIds(cfg) : [])])];
}
