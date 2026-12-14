import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { PG_URL, bootApp } from './support/app';

interface OpenApiDocument {
  paths: Record<string, Record<string, { security?: unknown[] }>>;
  components: { schemas: Record<string, unknown> };
}

describe.skipIf(!PG_URL)('health checks and OpenAPI (e2e, TEST_PG_URL)', () => {
  let app: Application;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ app, close } = await bootApp());
  });

  afterAll(() => close());

  test('liveness and readiness', async () => {
    await request(app).get('/health/live').expect(200);

    const ready = await request(app).get('/health/ready').expect(200).json();

    expect(ready).toMatchObject({ status: 'ok', info: { database: { status: 'up' } } });
  });

  test('the OpenAPI document marks guarded routes as needing a bearer token', async () => {
    const doc = await request(app).get('/openapi.json').expect(200).json<OpenApiDocument>();

    expect(doc.paths['/notes']?.get?.security).toEqual([{ bearer: [] }]);
    expect(doc.paths['/auth/sign-in']?.post?.security).toBeUndefined();
    expect(Object.keys(doc.components.schemas)).toEqual(
      expect.arrayContaining(['Note', 'NotesPage', 'TokenPair', 'SignUp', 'Me']),
    );
  });
});
