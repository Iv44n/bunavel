import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { Membership } from './interfaces/membership.interface';

@Injectable()
export class MembershipsService {
  private readonly sql = inject(Sql);

  async find(orgId: string, userId: string): Promise<Membership | undefined> {
    const [membership] = await this.sql<Membership[]>`
      select org_id as "orgId", user_id as "userId", role
      from memberships where org_id = ${orgId} and user_id = ${userId}`;

    return membership;
  }
}
