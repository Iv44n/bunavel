import { describe, expect, test } from 'bun:test';
import { Test } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { mcp, useTestEnv } from './helpers';

describe('the rate limit', () => {
  test('counts per client before the token is checked', async () => {
    const restoreEnv = useTestEnv();

    process.env.MCP_RATE_LIMIT = '3';

    const app = await Test.createTestingModule(AppModule).compile();

    try {
      await mcp(app, 'tools/list').expect(200);
      // Wrong tokens count too, so guessing tokens is slowed down like any other traffic.
      await mcp(app, 'tools/list', {}, { authorization: 'Bearer guess-1' }).expect(401);
      await mcp(app, 'tools/list', {}, { authorization: 'Bearer guess-2' }).expect(401);

      const limited = await mcp(app, 'tools/list').expect(429);

      expect(limited.headers.get('retry-after')).not.toBeNull();
    } finally {
      await app.close();
      delete process.env.MCP_RATE_LIMIT;
      restoreEnv();
    }
  });
});
