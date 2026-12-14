import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { AuditService } from '../audit/audit.service';
import type { OrgRole } from '../tenancy/interfaces/membership.interface';
import type { Organization } from './interfaces/organization.interface';

@Injectable()
export class OrganizationsService {
  private readonly sql = inject(Sql);
  private readonly audit = inject(AuditService);

  /** Creates the organization with its creator as the owner, in one transaction. */
  create(userId: string, name: string): Promise<Organization> {
    return this.sql.begin(async (tx) => {
      const [org] = await tx<{ id: string }[]>`
        insert into organizations (name) values (${name}) returning id`;

      await tx`
        insert into memberships (org_id, user_id, role) values (${org!.id}, ${userId}, 'owner')`;
      await this.audit.record(tx, {
        orgId: org!.id,
        actorId: userId,
        action: 'org.created',
        target: `org:${org!.id}`,
        data: { name },
      });

      return { id: org!.id, name, role: 'owner' as const };
    });
  }

  /** The organizations the user belongs to, with their role in each. */
  listFor(userId: string): Promise<Organization[]> {
    return this.sql<Organization[]>`
      select o.id, o.name, m.role
      from memberships m join organizations o on o.id = m.org_id
      where m.user_id = ${userId}
      order by o.created_at`;
  }

  async get(orgId: string, role: OrgRole): Promise<Organization> {
    const [org] = await this.sql<{ id: string; name: string }[]>`
      select id, name from organizations where id = ${orgId}`;

    return { ...org!, role };
  }
}
