import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Test, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { mcp, useTestEnv } from './helpers';

interface Result {
  result: Record<string, any>;
}

interface Failure {
  error: { code: number; message: string; data?: unknown };
}

describe('helpdesk tools, resources and prompts (Streamable HTTP)', () => {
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

  test('server/discover describes the server', async () => {
    const { result } = await mcp(app, 'server/discover').expect(200).json<Result>();

    expect(result).toMatchObject({
      resultType: 'complete',
      supportedVersions: expect.arrayContaining(['2026-07-28', '2025-11-25']),
      capabilities: { tools: {}, resources: {}, prompts: {} },
      ttlMs: expect.any(Number),
      cacheScope: 'private',
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'helpdesk', version: '1.0.0' } },
    });
  });

  test('lists the tools with JSON Schemas from their zod inputs', async () => {
    const { result } = await mcp(app, 'tools/list').expect(200).json<Result>();
    const search = result.tools.find((t: { name: string }) => t.name === 'search_tickets');

    expect(result.tools.map((t: { name: string }) => t.name)).toEqual([
      'search_tickets',
      'get_ticket',
      'add_reply',
      'set_status',
    ]);
    expect(search.inputSchema.properties.status.enum).toEqual(['open', 'pending', 'closed']);
    expect(search.outputSchema.required).toEqual(['tickets']);
  });

  test('calls tools, which change the tickets', async () => {
    const found = await mcp(app, 'tools/call', {
      name: 'search_tickets',
      arguments: { query: 'csv', status: 'open' },
    }).json<Result>();

    expect(found.result.structuredContent.tickets.map((t: { id: string }) => t.id)).toEqual([
      'T-1003',
    ]);

    await mcp(app, 'tools/call', {
      name: 'add_reply',
      arguments: { id: 'T-1003', body: 'We are looking into the export timeout.' },
    }).expect(200);

    const ticket = await mcp(app, 'tools/call', {
      name: 'get_ticket',
      arguments: { id: 'T-1003' },
    }).json<Result>();

    expect(ticket.result.content[0].text).toContain('We are looking into the export timeout.');
    expect(ticket.result.content[0].text).toContain('Status: pending');
    expect(ticket.result.content[1]).toEqual({
      type: 'resource_link',
      uri: 'helpdesk://tickets/T-1003',
      name: 'T-1003',
      mimeType: 'text/markdown',
    });
  });

  test('bad arguments and unknown tickets are tool errors the model can read', async () => {
    const bad = await mcp(app, 'tools/call', {
      name: 'get_ticket',
      arguments: { id: 'nope' },
    }).json<Result>();
    const missing = await mcp(app, 'tools/call', {
      name: 'set_status',
      arguments: { id: 'T-9999', status: 'closed' },
    }).json<Result>();

    expect(bad.result.isError).toBe(true);
    expect(bad.result.content[0].text).toContain('id');
    expect(missing.result).toMatchObject({ isError: true });
    expect(missing.result.content[0].text).toStartWith('No ticket T-9999');
  });

  test('an unknown tool is a protocol error', async () => {
    const res = await mcp(app, 'tools/call', { name: 'drop_tables', arguments: {} })
      .expect(400)
      .json<Failure>();

    expect(res.error).toMatchObject({ code: -32602, message: 'Unknown tool: drop_tables' });
  });

  test('lists and reads resources, through a URI template too', async () => {
    const list = await mcp(app, 'resources/list').json<Result>();
    const uris = list.result.resources.map((r: { uri: string }) => r.uri);

    expect(uris).toContain('helpdesk://guidelines');
    expect(uris).toContain('helpdesk://tickets/T-1001');
    expect(uris).not.toContain('helpdesk://tickets/T-1004'); // closed tickets aren't listed

    const templates = await mcp(app, 'resources/templates/list').json<Result>();

    expect(templates.result.resourceTemplates[0].uriTemplate).toBe('helpdesk://tickets/{id}');

    const closed = await mcp(app, 'resources/read', {
      uri: 'helpdesk://tickets/T-1004',
    }).json<Result>();

    expect(closed.result.contents[0]).toMatchObject({ mimeType: 'text/markdown' });
    expect(closed.result.contents[0].text).toStartWith('# T-1004: Feature request: dark mode');
  });

  test('a missing resource is -32602 with its uri', async () => {
    const res = await mcp(app, 'resources/read', { uri: 'helpdesk://tickets/T-0' })
      .expect(400)
      .json<Failure>();

    expect(res.error).toEqual({
      code: -32602,
      message: 'Resource not found',
      data: { uri: 'helpdesk://tickets/T-0' },
    });
  });

  test('the draft_reply prompt embeds the ticket and the guidelines', async () => {
    const list = await mcp(app, 'prompts/list').json<Result>();

    expect(list.result.prompts[0]).toMatchObject({
      name: 'draft_reply',
      arguments: [
        { name: 'ticket_id', required: true },
        { name: 'tone', required: false },
      ],
    });

    const { result } = await mcp(app, 'prompts/get', {
      name: 'draft_reply',
      arguments: { ticket_id: 'T-1001', tone: 'formal' },
    }).json<Result>();

    expect(result.messages[0].content.resource.uri).toBe('helpdesk://tickets/T-1001');
    expect(result.messages[1].content.text).toStartWith('Draft a formal reply to Maya Chen');

    const missing = await mcp(app, 'prompts/get', { name: 'draft_reply', arguments: {} })
      .expect(400)
      .json<Failure>();

    expect(missing.error.code).toBe(-32602);
  });
});
