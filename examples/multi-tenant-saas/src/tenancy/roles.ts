import type { OrgRole } from './interfaces/membership.interface';

const RANK: Record<OrgRole, number> = { member: 1, admin: 2, owner: 3 };

/** Whether `role` is `min` or above it: owner > admin > member. */
export function hasRole(role: OrgRole, min: OrgRole): boolean {
  return RANK[role] >= RANK[min];
}

/** Whether `role` ranks strictly above `other`. */
export function outranks(role: OrgRole, other: OrgRole): boolean {
  return RANK[role] > RANK[other];
}
