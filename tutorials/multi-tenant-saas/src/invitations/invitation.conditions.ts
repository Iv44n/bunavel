import { and, eq, exists, gt, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../database/db';
import { invitations, memberships } from '../database/schema';

/** For a query over `invitations`: not accepted yet, and not expired. */
export const isOpen = () =>
  and(isNull(invitations.acceptedAt), gt(invitations.expiresAt, sql`now()`));

/**
 * For a query over `invitations`: the inviter is still a member of the invitation's
 * organization and outranks the invited role (the owner invites anyone, an admin members).
 * The subquery refers to the outer row's columns, so it is checked per invitation, inside the
 * statement that reads or consumes it.
 */
export const inviterQualifies = (db: Db) =>
  exists(
    db
      .select({ one: sql`1` })
      .from(memberships)
      .where(
        and(
          eq(memberships.orgId, invitations.orgId),
          eq(memberships.userId, invitations.invitedBy),
          or(
            eq(memberships.role, 'owner'),
            and(eq(memberships.role, 'admin'), eq(invitations.role, 'member')),
          ),
        ),
      ),
  );
