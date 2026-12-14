import { RedisClient } from 'bun';
import { Redis, RedisWsAdapter } from 'bunavel/redis';
import { Test, connectWs, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { ConnectionsService } from '../src/chat/connections.service';
import { PresenceService } from '../src/chat/presence.service';
import { RedisKeys } from '../src/redis/redis-keys';

export const REDIS_URL = process.env.TEST_REDIS_URL;

/**
 * Points the app at the test Redis under a key prefix of its own (the example's name, the test
 * file and the process id), and returns a cleanup that deletes those keys and restores the env.
 * Every test signs up from the same address, so the sign-up limit is raised unless `env` sets it.
 */
export function useTestRedis(suffix: string, env: Record<string, string> = {}) {
  const prefix = `example_realtime_chat_${suffix}_${process.pid}`;
  const vars = { AUTH_RATE_LIMIT: '1000', ...env, REDIS_URL: REDIS_URL!, REDIS_PREFIX: prefix };
  const saved = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));

  Object.assign(process.env, vars);

  return async function cleanup() {
    const redis = new RedisClient(REDIS_URL!);
    let cursor = '0';

    try {
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}:*`, 'COUNT', 500);

        if (keys.length) await redis.del(...keys);

        cursor = next;
      } while (cursor !== '0');
    } finally {
      redis.close();
    }

    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

/** PresenceService as an instance builds it, kept where its test can reach it. */
class ReachablePresenceService extends PresenceService {
  static latest: ReachablePresenceService;

  constructor() {
    super();
    ReachablePresenceService.latest = this;
  }
}

/** ConnectionsService as an instance builds it, likewise. */
class ReachableConnectionsService extends ConnectionsService {
  static latest: ReachableConnectionsService;

  constructor() {
    super();
    ReachableConnectionsService.latest = this;
  }
}

/** One instance of the app, listening on a free port, with the Redis WebSocket adapter. */
export async function startInstance() {
  const app = await Test.createTestingModule(AppModule)
    .overrideProvider(PresenceService)
    .useClass(ReachablePresenceService)
    .overrideProvider(ConnectionsService)
    .useClass(ReachableConnectionsService)
    .compile();
  const presence: PresenceService = ReachablePresenceService.latest;
  const connections: ConnectionsService = ReachableConnectionsService.latest;

  app.useWebSocketAdapter(
    new RedisWsAdapter(app.get(Redis), { channel: app.get(RedisKeys).wsChannel() }),
  );

  const server = await app.listen({ port: 0, hostname: '127.0.0.1' });

  return { app, base: server.url, presence, connections };
}

export async function signUp(app: TestingModule, name: string) {
  return request(app)
    .post('/auth/signup')
    .send({ email: `${name}@example.com`, name, password: 'correct horse battery' })
    .expect(201)
    .json<{ token: string; user: { id: string; name: string } }>();
}

export async function ticketFor(app: TestingModule, token: string): Promise<string> {
  const res = await request(app)
    .post('/auth/ticket')
    .set('authorization', `Bearer ${token}`)
    .expect(200)
    .json<{ ticket: string }>();

  return res.ticket;
}

/** Opens a connection with a fresh ticket for a signed-in user. */
export async function connect(app: TestingModule, base: URL, token: string) {
  const ws = await connectWs(new URL(`/chat?ticket=${await ticketFor(app, token)}`, base));

  await ws.next('welcome');

  return ws;
}

/** Signs a user up and opens a connection for them. */
export async function connectAs(app: TestingModule, base: URL, name: string) {
  const { token, user } = await signUp(app, name);

  return { ws: await connect(app, base, token), user, token };
}
