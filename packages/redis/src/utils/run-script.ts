import type { RedisClient } from 'bun';

const shas = new Map<string, string>();

/**
 * Runs a Lua script by its SHA1 (EVALSHA), sending its body (EVAL) only when the server
 * doesn't have it yet (a NOSCRIPT error: first use, a restart, SCRIPT FLUSH), which also
 * caches it there. Bun's RedisClient has no scripting method: both go through `send()`.
 * Bun's error for the reply is a RedisError whose message starts with the server's
 * 'NOSCRIPT ...' text (probed on Bun 1.5; the docs only say error replies throw).
 */
export async function runScript(
  client: RedisClient,
  script: string,
  keys: readonly string[],
  args: readonly string[],
): Promise<unknown> {
  let sha = shas.get(script);

  if (sha === undefined)
    shas.set(script, (sha = new Bun.CryptoHasher('sha1').update(script).digest('hex')));

  const rest = [String(keys.length), ...keys, ...args];

  try {
    return await client.send('EVALSHA', [sha, ...rest]);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith('NOSCRIPT')) throw error;

    return client.send('EVAL', [script, ...rest]);
  }
}
