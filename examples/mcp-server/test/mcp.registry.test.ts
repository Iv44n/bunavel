import { describe, expect, spyOn, test } from 'bun:test';
import { Test } from 'bunavel/testing';
import { z } from 'zod';
import { McpModule } from '../src/mcp/mcp.module';
import { McpRegistry } from '../src/mcp/mcp.registry';
import { McpServer } from '../src/mcp/mcp.server';
import { meta } from './helpers';

describe('McpRegistry', () => {
  test("a tool's result must match its output schema", async () => {
    await using app = await Test.createTestingModule(McpModule).compile();
    const registry = app.get(McpRegistry);
    const quiet = spyOn(console, 'error').mockImplementation(() => {});

    registry.tool({
      name: 'count',
      description: 'Counts.',
      input: z.object({}),
      output: z.object({ count: z.int() }),
      run: () => ({
        content: [{ type: 'text', text: 'two' }],
        structuredContent: { count: 'two' },
      }),
    });

    expect(await registry.callTool('count', {})).toEqual({
      content: [{ type: 'text', text: 'Internal error' }],
      isError: true,
    });
    quiet.mockRestore();
  });

  test("the server adds its info to a result's _meta without dropping the tool's", async () => {
    await using app = await Test.createTestingModule(McpModule).compile();

    app.get(McpRegistry).tool({
      name: 'tagged',
      description: 'Returns a _meta of its own.',
      input: z.object({}),
      run: () => ({ content: [], _meta: { 'com.example/trace': 'abc' } }),
    });

    const response = await app.get(McpServer).handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'tagged', _meta: meta() },
    });

    expect(response).toMatchObject({
      result: {
        _meta: {
          'com.example/trace': 'abc',
          'io.modelcontextprotocol/serverInfo': { name: 'helpdesk' },
        },
      },
    });
  });
});
