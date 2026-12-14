import type { OrgRole } from '../../tenancy/interfaces/membership.interface';

/** An organization, with the signed-in user's role in it. */
export interface Organization {
  id: string;
  name: string;
  role: OrgRole;
}

export interface Member {
  userId: string;
  email: string;
  name: string;
  role: OrgRole;
}
