import { Injectable, inject } from 'bunavel';
import { InjectDrizzle, Transactional } from 'bunavel/drizzle';
import { asc, eq } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import type { Db } from '../database/db';
import { memberships, organizations } from '../database/schema';
import type { OrgRole } from '../tenancy/interfaces/membership.interface';
import type { Organization } from './interfaces/organization.interface';

@Injectable()
export class OrganizationsService {
  @InjectDrizzle() private readonly db!: Db;
  private readonly audit = inject(AuditService);

  /** Creates the organization with its creator as the owner, in one transaction. */
  @Transactional()
  async create(userId: string, name: string): Promise<Organization> {
    const [org] = await this.db
      .insert(organizations)
      .values({ name })
      .returning({ id: organizations.id });

    await this.db.insert(memberships).values({ orgId: org!.id, userId, role: 'owner' });
    await this.audit.record({
      orgId: org!.id,
      actorId: userId,
      action: 'org.created',
      target: `org:${org!.id}`,
      data: { name },
    });

    return { id: org!.id, name, role: 'owner' };
  }

  /** The organizations the user belongs to, with their role in each. */
  async listFor(userId: string): Promise<Organization[]> {
    return this.db
      .select({ id: organizations.id, name: organizations.name, role: memberships.role })
      .from(memberships)
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(eq(memberships.userId, userId))
      .orderBy(asc(organizations.createdAt));
  }

  async get(orgId: string, role: OrgRole): Promise<Organization> {
    const [org] = await this.db
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, orgId));

    return { ...org!, role };
  }
}
