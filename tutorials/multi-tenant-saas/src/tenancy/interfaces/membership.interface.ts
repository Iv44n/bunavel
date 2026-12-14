export type OrgRole = 'owner' | 'admin' | 'member';

/** The signed-in user's membership in the organization a request is for. */
export interface Membership {
  orgId: string;
  userId: string;
  role: OrgRole;
}
