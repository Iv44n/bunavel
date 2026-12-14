import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  inject,
} from 'bunavel';
import { safeEqual } from 'bunavel/auth';
import { Sql } from 'bunavel/sql';
import { AuditService } from '../audit/audit.service';
import { hashToken, randomToken } from '../common/tokens';
import type { AuthUser } from '../sessions/interfaces/auth-user.interface';
import type { Membership } from '../tenancy/interfaces/membership.interface';
import { outranks } from '../tenancy/roles';
import { InvitationMailer } from './invitation.mailer';
import type { Invitation } from './interfaces/invitation.interface';

const INVITATION_DAYS = 7;
const GONE = 'Invitation not found, already used or expired';

@Injectable()
export class InvitationsService {
  private readonly sql = inject(Sql);
  private readonly audit = inject(AuditService);
  private readonly mailer = inject(InvitationMailer);
  // For a query over `invitations i`: the inviter is still a member who outranks the invited role.
  private readonly inviterQualifies = this.sql`exists (
    select 1 from memberships m
    where m.org_id = i.org_id and m.user_id = i.invited_by
      and (m.role = 'owner' or (m.role = 'admin' and i.role = 'member')))`;

  /**
   * Stores the invitation (only the hash of its secret) and emails the link. Inviting the same
   * email again replaces the open invitation in one statement, so the old link stops working.
   * Members invite no one, admins invite members, the owner invites admins and members.
   */
  async invite(actor: Membership, inviter: AuthUser, email: string, role: Invitation['role']) {
    if (!outranks(actor.role, role)) {
      throw new ForbiddenException(`Your role (${actor.role}) can't invite someone as ${role}`);
    }

    const secret = randomToken();
    const invitation = await this.sql.begin(async (tx) => {
      const [member] = await tx`
        select 1 from memberships m join users u on u.id = m.user_id
        where m.org_id = ${actor.orgId} and u.email = ${email}`;

      if (member) throw new ConflictException(`${email} is already a member`);

      const [row] = await tx<Invitation[]>`
        insert into invitations (org_id, email, role, token_hash, invited_by, expires_at)
        values (${actor.orgId}, ${email}, ${role}, ${hashToken(secret)}, ${actor.userId},
                now() + make_interval(days => ${INVITATION_DAYS}))
        on conflict (org_id, email) where accepted_at is null do update
          set role = excluded.role, token_hash = excluded.token_hash,
              invited_by = excluded.invited_by, expires_at = excluded.expires_at
          -- An admin can't replace (and so downgrade) the owner's open admin invitation,
          -- unless it has expired.
          where invitations.role = 'member' or ${actor.role} = 'owner'
             or invitations.expires_at <= now()
        returning id, email, role, expires_at as "expiresAt"`;

      if (!row) throw new ForbiddenException('Only the owner can replace this invitation');

      await this.audit.record(tx, {
        orgId: actor.orgId,
        actorId: actor.userId,
        action: 'member.invited',
        target: `invitation:${row.id}`,
        data: { email, role },
      });

      return row;
    });
    const [org] = await this.sql<{ name: string }[]>`
      select name from organizations where id = ${actor.orgId}`;

    await this.mailer.send({
      to: email,
      orgName: org!.name,
      inviterName: inviter.name,
      role,
      token: `${invitation.id}.${secret}`,
    });

    return invitation;
  }

  /** Invitations that can still be accepted: open, unexpired, and the inviter still outranks them. */
  listOpen(orgId: string): Promise<Invitation[]> {
    return this.sql<Invitation[]>`
      select i.id, i.email, i.role, i.expires_at as "expiresAt" from invitations i
      where i.org_id = ${orgId} and i.accepted_at is null and i.expires_at > now()
        and ${this.inviterQualifies}
      order by i.created_at`;
  }

  /** Deletes an open invitation, so its link stops working. Needs a role above the invited one. */
  revoke(actor: Membership, id: string): Promise<void> {
    return this.sql.begin(async (tx) => {
      const [invitation] = await tx<Pick<Invitation, 'email' | 'role'>[]>`
        select email, role from invitations
        where id = ${id} and org_id = ${actor.orgId} and accepted_at is null
        for update`;

      if (!invitation) throw new NotFoundException('Invitation not found');

      if (!outranks(actor.role, invitation.role)) {
        throw new ForbiddenException(`Your role (${actor.role}) can't revoke this invitation`);
      }

      await tx`delete from invitations where id = ${id} and org_id = ${actor.orgId}`;
      await this.audit.record(tx, {
        orgId: actor.orgId,
        actorId: actor.userId,
        action: 'invitation.revoked',
        target: `invitation:${id}`,
        data: invitation,
      });
    });
  }

  /**
   * Accepts an invitation for the signed-in user, whose email must be the invited one. The secret
   * is compared in constant time, and the update that consumes the invitation only matches an
   * open one, so two concurrent accepts can't both succeed. It also checks that the inviter
   * still outranks the invited role: an admin removed or demoted since can't bring anyone in.
   */
  async accept(user: AuthUser, token: string) {
    const [id = '', secret = ''] = token.split('.');
    const [found] = await this.sql<{ email: string; token_hash: string }[]>`
      select email, token_hash from invitations
      where id = ${id} and accepted_at is null and expires_at > now()`;

    if (!found || !safeEqual(hashToken(secret), found.token_hash)) {
      throw new NotFoundException(GONE);
    }

    if (found.email !== user.email) {
      throw new ForbiddenException('This invitation was sent to another email address');
    }

    return this.sql.begin(async (tx) => {
      const [consumed] = await tx<{ orgId: string; role: Invitation['role'] }[]>`
        update invitations i set accepted_at = now()
        where i.id = ${id} and i.token_hash = ${found.token_hash}
          and i.accepted_at is null and i.expires_at > now()
          and ${this.inviterQualifies}
        returning i.org_id as "orgId", i.role`;

      if (!consumed) throw new NotFoundException(GONE);

      const joined = await tx`
        insert into memberships (org_id, user_id, role)
        values (${consumed.orgId}, ${user.id}, ${consumed.role})
        on conflict do nothing`;

      if (joined.count === 0) throw new ConflictException('You are already a member');

      await this.audit.record(tx, {
        orgId: consumed.orgId,
        actorId: user.id,
        action: 'member.joined',
        target: `user:${user.id}`,
        data: { role: consumed.role, invitationId: id },
      });

      return { orgId: consumed.orgId, role: consumed.role };
    });
  }
}
