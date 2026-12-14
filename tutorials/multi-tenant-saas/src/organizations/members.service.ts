import { ForbiddenException, Injectable, NotFoundException, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { AuditService } from '../audit/audit.service';
import type { Membership, OrgRole } from '../tenancy/interfaces/membership.interface';
import { outranks } from '../tenancy/roles';
import type { Member } from './interfaces/organization.interface';

@Injectable()
export class MembersService {
  private readonly sql = inject(Sql);
  private readonly audit = inject(AuditService);

  list(orgId: string): Promise<Member[]> {
    return this.sql<Member[]>`
      select u.id as "userId", u.email, u.name, m.role
      from memberships m join users u on u.id = m.user_id
      where m.org_id = ${orgId}
      order by m.created_at`;
  }

  /** Only the owner changes roles (the route says so), and the owner's own role never changes. */
  changeRole(actor: Membership, userId: string, role: Exclude<OrgRole, 'owner'>): Promise<Member> {
    return this.sql.begin(async (tx) => {
      const [member] = await tx<Member[]>`
        update memberships m set role = ${role}
        from users u
        where m.org_id = ${actor.orgId} and m.user_id = ${userId}
          and m.role <> 'owner' and u.id = m.user_id
        returning u.id as "userId", u.email, u.name, m.role`;

      if (!member) throw new NotFoundException('Member not found');

      await this.audit.record(tx, {
        orgId: actor.orgId,
        actorId: actor.userId,
        action: 'member.role_changed',
        target: `user:${userId}`,
        data: { role },
      });

      return member;
    });
  }

  /** Removes a member the actor outranks: the owner removes admins, admins remove members. */
  remove(actor: Membership, userId: string): Promise<void> {
    return this.sql.begin(async (tx) => {
      const [target] = await tx<{ role: OrgRole }[]>`
        select role from memberships
        where org_id = ${actor.orgId} and user_id = ${userId}
        for update`;

      if (!target) throw new NotFoundException('Member not found');

      if (!outranks(actor.role, target.role)) {
        throw new ForbiddenException(`An ${actor.role} can't remove an ${target.role}`);
      }

      await tx`delete from memberships where org_id = ${actor.orgId} and user_id = ${userId}`;
      await this.audit.record(tx, {
        orgId: actor.orgId,
        actorId: actor.userId,
        action: 'member.removed',
        target: `user:${userId}`,
        data: { role: target.role },
      });
    });
  }
}
