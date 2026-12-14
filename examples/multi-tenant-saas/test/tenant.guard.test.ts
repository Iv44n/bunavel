import { describe, expect, test } from 'bun:test';
import { Controller, Delete, Get, UseGuards, type Ctx } from 'bunavel';
import { AuthModule } from 'bunavel/auth';
import { Test, request } from 'bunavel/testing';
import { MinRole } from '../src/tenancy/decorators/min-role.decorator';
import { TenantGuard, currentMembership } from '../src/tenancy/guards/tenant.guard';
import type { Membership } from '../src/tenancy/interfaces/membership.interface';
import { MembershipsService } from '../src/tenancy/memberships.service';

// No database: MembershipsService is replaced by a fixed list.
const ORG = '0b9a3f4e-6c2d-4f7a-9e1b-2c3d4e5f6a7b';
const OTHER_ORG = '1c8b2e3d-5a4f-4e6b-8d0c-1b2a3c4d5e6f';
const memberships: Membership[] = [
  { orgId: ORG, userId: 'ada', role: 'owner' },
  { orgId: ORG, userId: 'mia', role: 'member' },
];

const fakeMemberships: Pick<MembershipsService, 'find'> = {
  find: async (orgId, userId) => memberships.find((m) => m.orgId === orgId && m.userId === userId),
};

@Controller('/orgs/:orgId/things')
@UseGuards(TenantGuard)
class ThingsController {
  @Get('/')
  list(ctx: Ctx<'/'>) {
    return currentMembership(ctx);
  }

  @Delete('/')
  @MinRole('admin')
  clear() {
    return { cleared: true };
  }
}

async function app() {
  return Test.createTestingModule({
    imports: [
      // The test signs users in by name; the real app resolves them from a bearer token.
      AuthModule.forRoot({
        authenticate: (ctx) => {
          const id = ctx.headers.get('x-test-user');

          return id ? { id, email: `${id}@example.com`, name: id } : null;
        },
      }),
    ],
    controllers: [ThingsController],
    providers: [MembershipsService],
  })
    .overrideProvider(MembershipsService)
    .useValue(fakeMemberships as MembershipsService)
    .compile();
}

describe('TenantGuard', () => {
  test('a member gets through, and the handler reads their membership', async () => {
    await using server = await app();
    const res = await request(server).get(`/orgs/${ORG}/things`).set('x-test-user', 'mia');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ orgId: ORG, userId: 'mia', role: 'member' });
  });

  test('anonymous is 401; a non-member and an unknown or malformed org are all 404', async () => {
    await using server = await app();

    await request(server).get(`/orgs/${ORG}/things`).expect(401);
    await request(server).get(`/orgs/${ORG}/things`).set('x-test-user', 'bob').expect(404);
    await request(server).get(`/orgs/${OTHER_ORG}/things`).set('x-test-user', 'ada').expect(404);
    await request(server).get('/orgs/acme/things').set('x-test-user', 'ada').expect(404);
  });

  test('@MinRole refuses a lower role with 403', async () => {
    await using server = await app();

    await request(server).delete(`/orgs/${ORG}/things`).set('x-test-user', 'mia').expect(403);
    await request(server)
      .delete(`/orgs/${ORG}/things`)
      .set('x-test-user', 'ada')
      .expect(200, { cleared: true });
  });
});
