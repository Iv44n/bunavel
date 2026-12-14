import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { TOKEN, mcp, meta, useTestEnv } from './helpers';

describe('the Streamable HTTP transport', () => {
  let app: TestingModule;
  let restoreEnv: () => void;

  beforeAll(async () => {
    restoreEnv = useTestEnv();
    app = await Test.createTestingModule(AppModule).compile();
  });

  afterAll(async () => {
    await app.close();
    restoreEnv();
  });

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    request(app)
      .post('/mcp')
      .set({ authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...headers })
      .send(typeof body === 'string' ? body : JSON.stringify(body));

  test('requires the bearer token', async () => {
    await mcp(app, 'tools/list', {}, { authorization: '' }).expect(401);
    await mcp(app, 'tools/list', {}, { authorization: 'Bearer wrong' }).expect(401);
  });

  test('refuses browser origins that are not allowed', async () => {
    await mcp(app, 'tools/list', {}, { origin: 'https://evil.example' }).expect(403);
    await mcp(app, 'tools/list', {}, { origin: 'https://app.example' }).expect(200);
    // Before anything else, the 405 included.
    await request(app).get('/mcp').set('origin', 'https://evil.example').expect(403);
  });

  test('refuses requests with a mirrored header missing, or no clientCapabilities', async () => {
    const code = async (req: ReturnType<typeof mcp>) =>
      (await req.expect(400).json<{ error: { code: number } }>()).error.code;
    const read = { uri: 'helpdesk://guidelines' };

    expect(await code(mcp(app, 'tools/list', {}, { 'mcp-protocol-version': '' }))).toBe(-32020);
    expect(await code(mcp(app, 'tools/list', {}, { 'mcp-method': '' }))).toBe(-32020);
    expect(await code(mcp(app, 'resources/read', read, { 'mcp-name': '' }))).toBe(-32020);

    const noCapabilities = await post(
      {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/list',
        params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } },
      },
      { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' },
    )
      .expect(400)
      .json<{ error: { code: number } }>();

    expect(noCapabilities.error.code).toBe(-32602);
  });

  test('headers must match the body', async () => {
    const wrongName = await mcp(
      app,
      'tools/call',
      { name: 'get_ticket', arguments: { id: 'T-1001' } },
      {
        'mcp-name': 'set_status',
      },
    )
      .expect(400)
      .json<{ error: { code: number } }>();

    expect(wrongName.error.code).toBe(-32020);
    await mcp(app, 'tools/list', {}, { 'mcp-method': 'prompts/list' }).expect(400);
    await mcp(app, 'tools/list', {}, { 'mcp-protocol-version': '2025-11-25' }).expect(400);
    // A Base64-encoded Mcp-Name is decoded before the comparison.
    await mcp(
      app,
      'resources/read',
      { uri: 'helpdesk://guidelines' },
      {
        'mcp-name': `=?base64?${btoa('helpdesk://guidelines')}?=`,
      },
    ).expect(200);
  });

  test('an unsupported version lists the supported ones', async () => {
    const res = await post(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { _meta: { ...meta(), 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } },
      },
      { 'mcp-protocol-version': '1900-01-01', 'mcp-method': 'tools/list' },
    )
      .expect(400)
      .json<{ error: { code: number; data: { supported: string[] } } }>();

    expect(res.error.code).toBe(-32022);
    expect(res.error.data.supported).toContain('2026-07-28');
  });

  test('maps JSON-RPC failures to HTTP statuses', async () => {
    await post('{not json').expect(400, {
      jsonrpc: '2.0',
      error: { code: -32700, message: 'Parse error' },
    });
    await post([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }]).expect(400); // no batches
    await mcp(app, 'tasks/list').expect(404);
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }).expect(202, '');
    await request(app).get('/mcp').expect(405).expect('allow', 'POST');
    await request(app).delete('/mcp').expect(405);
  });

  test('serves legacy clients: initialize, then requests without _meta', async () => {
    const init = await post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'old', version: '1' },
      },
    })
      .expect(200)
      .json<{ result: { protocolVersion: string; serverInfo: { name: string } } }>();

    expect(init.result).toMatchObject({
      protocolVersion: '2025-06-18',
      serverInfo: { name: 'helpdesk' },
    });

    const list = await post(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { 'mcp-protocol-version': '2025-06-18' },
    )
      .expect(200)
      .json<{ result: { tools: unknown[] } }>();

    expect(list.result.tools).toHaveLength(4);
    await post(
      { jsonrpc: '2.0', id: 3, method: 'ping' },
      { 'mcp-protocol-version': '2025-06-18' },
    ).expect(200);
  });
});

describe('the stdio transport', () => {
  test('answers one JSON-RPC message per line, and exits when stdin closes', async () => {
    const child = Bun.spawn([process.execPath, 'src/stdio.ts'], {
      cwd: `${import.meta.dir}/..`,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const lines = [
      { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta() } },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_ticket', arguments: { id: 'T-1002' }, _meta: meta() },
      },
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 99 } },
    ];

    child.stdin.write(`${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`);
    await child.stdin.end();

    const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    // Every line on stdout must be a JSON-RPC message: nothing else may be written there.
    const replies = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const byId = (id: number) => replies.find((r) => r.id === id);

    expect(code).toBe(0);
    expect(replies).toHaveLength(3); // no answer to the notification
    expect(byId(1).result.supportedVersions).toContain('2026-07-28');
    expect(byId(2).result.content[0].text).toStartWith(
      '# T-1002: Invoice shows the wrong billing address',
    );
    expect(replies.find((r) => r.id === undefined).error.code).toBe(-32700);
  });
});
