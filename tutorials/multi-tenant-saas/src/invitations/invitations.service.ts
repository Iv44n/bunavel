import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  inject,
} from 'bunavel';
import { safeEqual } from 'bunavel/auth';
import { InjectDrizzle, Transactional } from 'bunavel/drizzle';
import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { hashToken, randomToken } from '../common/tokens';
import type { Db } from '../database/db';
import { invitations, memberships, organizations, users } from '../database/schema';
import type { AuthUser } from '../sessions/interfaces/auth-user.interface';
import type { Membership } from '../tenancy/interfaces/membership.interface';
import { outranks } from '../tenancy/roles';
import { InvitationMailer } from './invitation.mailer';
import { inviterQualifies, isOpen } from './invitation.conditions';
import type { Invitation } from './interfaces/invitation.interface';

const INVITATION_DAYS = 7;
const GONE = 'Invitation not found, already used or expired';

const columns = {
  id: invitations.id,
  email: invitations.email,
  role: invitations.role,
  expiresAt: invitations.expiresAt,
};

@Injectable()
export class InvitationsService {
  @InjectDrizzle() private readonly db!: Db;
  private readonly audit = inject(AuditService);
  private readonly mailer = inject(InvitationMailer);

  /**
   * Stores the invitation (only the hash of its secret) and emails the link once it is
   * committed. Members invite no one, admins invite members, the owner invites admins and members.
   */
  async invite(actor: Membership, inviter: AuthUser, email: string, role: Invitation['role']) {
    if (!outranks(actor.role, role)) {
      throw new ForbiddenException(`Your role (${actor.role}) can't invite someone as ${role}`);
    }

    const secret = randomToken();
    const invitation = await this.store(actor, email, role, hashToken(secret));
    const [org] = await this.db
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, actor.orgId));

    await this.mailer.send({
      to: email,
      orgName: org!.name,
      inviterName: inviter.name,
      role,
      token: `${invitation.id}.${secret}`,
    });

    return invitation;
  }

  /**
   * Inviting the same email again replaces the open invitation in one statement (the partial
   * unique index allows one open invitation per email and organization), so the old link
   * stops working.
   */
  @Transactional()
  private async store(actor: Membership, email: string, role: Invitation['role'], hash: string) {
    const [member] = await this.db
      .select({ userId: memberships.userId })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.orgId, actor.orgId), eq(users.email, email)));

    if (member) throw new ConflictException(`${email} is already a member`);

    const [row] = await this.db
      .insert(invitations)
      .values({
        orgId: actor.orgId,
        email,
        role,
        tokenHash: hash,
        invitedBy: actor.userId,
        expiresAt: sql`now() + make_interval(days => ${INVITATION_DAYS})`,
      })
      .onConflictDoUpdate({
        target: [invitations.orgId, invitations.email],
        targetWhere: isNull(invitations.acceptedAt),
        set: {
          role: sql`excluded.role`,
          tokenHash: sql`excluded.token_hash`,
          invitedBy: sql`excluded.invited_by`,
          expiresAt: sql`excluded.expires_at`,
        },
        // An admin can't replace (and so downgrade) the owner's open admin invitation, unless
        // it has expired. No row comes back when this doesn't match.
        setWhere:
          actor.role === 'owner'
            ? undefined
            : or(eq(invitations.role, 'member'), lte(invitations.expiresAt, sql`now()`)),
      })
      .returning(columns);

    if (!row) throw new ForbiddenException('Only the owner can replace this invitation');

    await this.audit.record({
      orgId: actor.orgId,
      actorId: actor.userId,
      action: 'member.invited',
      target: `invitation:${row.id}`,
      data: { email, role },
    });

    return row;
  }

  /** Invitations that can still be accepted: open, unexpired, and the inviter still outranks them. */
  async listOpen(orgId: string): Promise<Invitation[]> {
    return this.db
      .select(columns)
      .from(invitations)
      .where(and(eq(invitations.orgId, orgId), isOpen(), inviterQualifies(this.db)))
      .orderBy(asc(invitations.createdAt));
  }

  /** Deletes an open invitation, so its link stops working. Needs a role above the invited one. */
  @Transactional()
  async revoke(actor: Membership, id: string): Promise<void> {
    const where = and(
      eq(invitations.id, id),
      eq(invitations.orgId, actor.orgId),
      isNull(invitations.acceptedAt),
    );
    const [invitation] = await this.db
      .select({ email: invitations.email, role: invitations.role })
      .from(invitations)
      .where(where)
      .for('update');

    if (!invitation) throw new NotFoundException('Invitation not found');

    if (!outranks(actor.role, invitation.role)) {
      throw new ForbiddenException(`Your role (${actor.role}) can't revoke this invitation`);
    }

    await this.db.delete(invitations).where(where);
    await this.audit.record({
      orgId: actor.orgId,
      actorId: actor.userId,
      action: 'invitation.revoked',
      target: `invitation:${id}`,
      data: invitation,
    });
  }

  /**
   * Accepts an invitation for the signed-in user, whose email must be the invited one. The
   * secret is compared in constant time before anything changes.
   */
  async accept(user: AuthUser, token: string) {
    const [id = '', secret = ''] = token.split('.');
    const [found] = await this.db
      .select({ email: invitations.email, tokenHash: invitations.tokenHash })
      .from(invitations)
      .where(and(eq(invitations.id, id), isOpen()));

    if (!found || !safeEqual(hashToken(secret), found.tokenHash)) {
      throw new NotFoundException(GONE);
    }

    if (found.email !== user.email) {
      throw new ForbiddenException('This invitation was sent to another email address');
    }

    return this.consume(user, id, found.tokenHash);
  }

  /**
   * One update consumes the invitation, and it only matches an open one, so two concurrent
   * accepts can't both succeed: the second waits for the first's row lock, then matches
   * nothing. The same update checks that the inviter still outranks the invited role: an
   * admin removed or demoted since can't bring anyone in.
   */
  @Transactional()
  private async consume(user: AuthUser, id: string, tokenHash: string) {
    const [consumed] = await this.db
      .update(invitations)
      .set({ acceptedAt: sql`now()` })
      .where(
        and(
          eq(invitations.id, id),
          eq(invitations.tokenHash, tokenHash),
          isOpen(),
          inviterQualifies(this.db),
        ),
      )
      .returning({ orgId: invitations.orgId, role: invitations.role });

    if (!consumed) throw new NotFoundException(GONE);

    const joined = await this.db
      .insert(memberships)
      .values({ orgId: consumed.orgId, userId: user.id, role: consumed.role })
      .onConflictDoNothing()
      .returning({ userId: memberships.userId });

    if (joined.length === 0) throw new ConflictException('You are already a member');

    await this.audit.record({
      orgId: consumed.orgId,
      actorId: user.id,
      action: 'member.joined',
      target: `user:${user.id}`,
      data: { role: consumed.role, invitationId: id },
    });

    return { orgId: consumed.orgId, role: consumed.role };
  }
}
