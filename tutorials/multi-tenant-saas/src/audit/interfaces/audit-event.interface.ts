export type AuditAction =
  | 'org.created'
  | 'member.invited'
  | 'invitation.revoked'
  | 'member.joined'
  | 'member.role_changed'
  | 'member.removed'
  | 'project.created'
  | 'project.updated'
  | 'project.deleted';

/** What happened, in which organization, by whom, to what. */
export interface AuditEntry {
  orgId: string;
  actorId: string;
  action: AuditAction;
  target: string;
  data?: Record<string, unknown>;
}

export interface AuditEvent extends Omit<AuditEntry, 'orgId' | 'actorId'> {
  id: string;
  /** Null once the actor's account is deleted: the entry stays. */
  actorId: string | null;
  createdAt: Date;
}
