// AuthGuard, @Roles and @Can on gRPC methods: the token comes from the call's metadata, and a
// refusal is the gRPC status UNAUTHENTICATED (16) or PERMISSION_DENIED (7).
import { afterEach, describe, expect, test } from 'bun:test';
import { Metadata } from '@grpc/grpc-js';
import { Controller, Module, UseGuards } from 'bunavel';
import { AuthGuard, Can, Roles } from 'bunavel/auth';
import { GrpcMethod, type ReplyStream, type RpcContext } from 'bunavel/microservices';
import { JwtAuthModule, idOf, tokenFor, type Name } from './fixtures/auth-transports';
import { closeOpened, grpcClient, grpcError, heroProto, startGrpc } from './fixtures/grpc-helpers';

interface Hero {
  id: number;
  name: string;
}
interface HeroService {
  findOne(req: { id: number }, metadata?: Metadata): ReplyStream<Hero>;
  meta(req: { id: number }, metadata?: Metadata): ReplyStream<Hero>;
  unicode(req: Hero, metadata?: Metadata): ReplyStream<Hero>;
}

@Controller()
@UseGuards(AuthGuard)
class Heroes {
  @GrpcMethod('HeroService', 'FindOne')
  findOne(data: { id: number }, _call: unknown, ctx: RpcContext) {
    return { id: data.id, name: idOf(ctx.user) ?? '' };
  }

  @Roles('admin')
  @GrpcMethod('HeroService', 'Meta')
  meta(data: { id: number }) {
    return { id: data.id, name: 'admin only' };
  }

  @Can('report.export', (ctx) => [(ctx as unknown as RpcContext<Hero>).data.name as 'csv'])
  @GrpcMethod('HeroService', 'Unicode')
  unicode(hero: Hero) {
    return hero;
  }
}

@Module({ imports: [JwtAuthModule], controllers: [Heroes] })
class HeroApp {}

afterEach(closeOpened);

async function heroes() {
  const options = { package: 'hero', protoPath: heroProto };
  const { url } = await startGrpc(HeroApp, options);

  return grpcClient({ ...options, url }).getService<HeroService>('HeroService');
}

async function signedIn(name: Name): Promise<Metadata> {
  const metadata = new Metadata();

  metadata.set('authorization', `Bearer ${await tokenFor(name)}`);

  return metadata;
}

describe('gRPC: the JWT authenticator', () => {
  test('the bearer token in the metadata signs the call in', async () => {
    const service = await heroes();

    expect(await service.findOne({ id: 1 }, await signedIn('ada'))).toEqual({
      id: 1,
      name: 'ada',
    });
  });

  test('a call without a token fails with UNAUTHENTICATED', async () => {
    const service = await heroes();

    expect(await grpcError(service.findOne({ id: 1 }))).toEqual({
      code: 16,
      message: 'Unauthorized',
    });
  });

  test('@Roles: PERMISSION_DENIED for the wrong role', async () => {
    const service = await heroes();

    expect(await service.meta({ id: 2 }, await signedIn('ada'))).toEqual({
      id: 2,
      name: 'admin only',
    });
    expect(await grpcError(service.meta({ id: 2 }, await signedIn('bob')))).toEqual({
      code: 7,
      message: 'Missing role',
    });
  });

  test('@Can: the ability gets the call user and the request', async () => {
    const service = await heroes();
    const bob = await signedIn('bob');

    expect(await service.unicode({ id: 3, name: 'csv' }, bob)).toEqual({ id: 3, name: 'csv' });
    expect(await grpcError(service.unicode({ id: 3, name: 'pdf' }, bob))).toEqual({
      code: 7,
      message: 'Not allowed to report.export',
    });
  });
});
