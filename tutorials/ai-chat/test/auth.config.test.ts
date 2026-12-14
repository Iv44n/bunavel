import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test';
import { loadUsers } from '../src/auth/auth.config';

const A = 'a1a1a1a1a1a1a1a1a1a1a1a1';
const B = 'b2b2b2b2b2b2b2b2b2b2b2b2';

describe('loadUsers', () => {
  let warn: Mock<typeof console.warn>;

  beforeEach(() => {
    warn = spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => warn.mockRestore());

  test('parses API_TOKENS', () => {
    const users = loadUsers({ API_TOKENS: `${A}:alice, ${B}:bob` });

    expect([...users.values()]).toEqual([{ id: 'alice' }, { id: 'bob' }]);
    expect(warn).not.toHaveBeenCalled();
  });

  test('uses development tokens only outside production, and warns', () => {
    expect(loadUsers({}).size).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(() => loadUsers({ NODE_ENV: 'production' })).toThrow('API_TOKENS must be set');
  });

  test('refuses the development tokens on an address other machines can reach', () => {
    expect(loadUsers({ HOST: '127.0.0.1' }).size).toBe(2);
    expect(() => loadUsers({ HOST: '0.0.0.0' })).toThrow(
      'API_TOKENS must be set to listen on 0.0.0.0',
    );
  });

  test('refuses malformed entries and short tokens, such as the .env.example placeholder', () => {
    expect(() => loadUsers({ API_TOKENS: 'change-me' })).toThrow('expected token:userId');
    expect(() => loadUsers({ API_TOKENS: 'short:alice' })).toThrow('shorter than 24');
  });
});
