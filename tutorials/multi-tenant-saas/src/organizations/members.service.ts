import { ForbiddenException, Injectable, NotFoundException, inject } from 'bunavel';
import { InjectDrizzle, Transactional } from 'bunavel/drizzle';
import { and, asc, eq, ne } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import type { Db } from '../database/db';
import { memberships, users } from '../database/schema';
import type { Membership, OrgRole } from '../tenancy/interfaces/membership.interface';
import { outranks } from '../tenancy/roles';
import type { Member } from './interfaces/organization.interface';

@Injectable()
export class MembersService {
  @InjectDrizzle() private readonly db!: Db;
  private readonly audit = inject(AuditService);

  async list(orgId: string): Promise<Member[]> {
    return this.db
      .select({ userId: users.id, email: users.email, name: users.name, role: memberships.role })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.orgId, orgId))
      .orderBy(asc(memberships.createdAt));
  }

  /** Only the owner changes roles (the route says so), and the owner's own role never changes. */
  @Transactional()
  async changeRole(
    actor: Membership,
    userId: string,
    role: Exclude<OrgRole, 'owner'>,
  ): Promise<Member> {
    const [changed] = await this.db
      .update(memberships)
      .set({ role })
      .where(
        and(
          eq(memberships.orgId, actor.orgId),
          eq(memberships.userId, userId),
          ne(memberships.role, 'owner'),
        ),
      )
      .returning({ userId: memberships.userId });

    if (!changed) throw new NotFoundException('Member not found');

    const [user] = await this.db
      .select({ email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, userId));

    await this.audit.record({
      orgId: actor.orgId,
      actorId: actor.userId,
      action: 'member.role_changed',
      target: `user:${userId}`,
      data: { role },
    });

    return { userId, email: user!.email, name: user!.name, role };
  }

  /** Removes a member the actor outranks: the owner removes admins, admins remove members. */
  @Transactional()
  async remove(actor: Membership, userId: string): Promise<void> {
    const where = and(eq(memberships.orgId, actor.orgId), eq(memberships.userId, userId));
    // Locked until the transaction ends, so the role can't change between check and delete.
    const [target] = await this.db
      .select({ role: memberships.role })
      .from(memberships)
      .where(where)
      .for('update');

    if (!target) throw new NotFoundException('Member not found');

    if (!outranks(actor.role, target.role)) {
      throw new ForbiddenException(`An ${actor.role} can't remove an ${target.role}`);
    }

    await this.db.delete(memberships).where(where);
    await this.audit.record({
      orgId: actor.orgId,
      actorId: actor.userId,
      action: 'member.removed',
      target: `user:${userId}`,
      data: { role: target.role },
    });
  }
}
