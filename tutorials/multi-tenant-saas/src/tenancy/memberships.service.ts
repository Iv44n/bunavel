import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../database/db';
import { memberships } from '../database/schema';
import type { Membership } from './interfaces/membership.interface';

@Injectable()
export class MembershipsService {
  @InjectDrizzle() private readonly db!: Db;

  async find(orgId: string, userId: string): Promise<Membership | undefined> {
    const [membership] = await this.db
      .select({ orgId: memberships.orgId, userId: memberships.userId, role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));

    return membership;
  }
}
