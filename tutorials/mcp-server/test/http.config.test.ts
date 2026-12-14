import { afterAll, beforeAll, describe, expect, spyOn, test, type Mock } from 'bun:test';
import { loadHttpConfig } from '../src/http/http.config';

describe('loadHttpConfig', () => {
  let warn: Mock<typeof console.warn>;

  beforeAll(() => {
    warn = spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterAll(() => warn.mockRestore());

  test('falls back to a development token outside production', () => {
    expect(loadHttpConfig({})).toEqual({
      token: 'dev-mcp-token',
      allowedOrigins: [],
      rateLimit: 300,
    });
    expect(warn).toHaveBeenCalled();
  });

  test('requires a long token in production', () => {
    expect(() => loadHttpConfig({ NODE_ENV: 'production' })).toThrow('MCP_TOKEN must be set');
    // The .env.example placeholder is too short to pass.
    expect(() => loadHttpConfig({ NODE_ENV: 'production', MCP_TOKEN: 'change-me' })).toThrow(
      '32 characters',
    );
  });

  test('refuses the development token on an address other machines can reach', () => {
    expect(() => loadHttpConfig({ HOST: '0.0.0.0' })).toThrow('MCP_TOKEN must be set to listen');
  });

  test('refuses a rate limit that is not a positive integer', () => {
    for (const MCP_RATE_LIMIT of ['0', '-5', '1.5', 'many']) {
      expect(() => loadHttpConfig({ MCP_RATE_LIMIT })).toThrow('MCP_RATE_LIMIT must be a positive');
    }
  });

  test('reads the allowed origins', () => {
    const config = loadHttpConfig({ MCP_ALLOWED_ORIGINS: 'https://a.example, https://b.example' });

    expect(config.allowedOrigins).toEqual(['https://a.example', 'https://b.example']);
  });
});
