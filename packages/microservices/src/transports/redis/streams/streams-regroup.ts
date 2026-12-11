import type { RedisClient } from 'bun';

/**
 * An entry a reader knows was in a stream, as Redis gave it (`[id, [field, value, ...]]`): the
 * last one it was given, or where its group was at open (fields unknown if that one is gone).
 */
export type StreamMark = readonly [id: string, fields: unknown];

/**
 * Makes `group` again on `key`, in one script, so the stream can't be deleted or replaced between
 * the checks and XGROUP CREATE. The question is whether the stream is still the one the mark was
 * read from: after a DEL, XADD's ids start over, so the new stream's entries may have ids at or
 * below the mark's (in the same ms, or given explicitly) and would be skipped by a group made
 * after it. It starts from `0` when the stream is provably not the marked one:
 *
 * - no key: deleted (whatever stream exists by the time a server reads is new);
 * - `last-generated-id` below the mark: a stream's ids never go back;
 * - an entry with the mark's id whose fields hash differently: another entry took the id.
 *
 * Each rule looks only at the mark and the stream as it is now, so none goes stale when another
 * server made the group again after a DEL this reader never saw. (A count such as
 * `entries-added`, read earlier, can't be trusted that way: its stream may since have been
 * replaced by one whose ids carry on past it.)
 *
 * Else it is taken for the marked stream (its group was destroyed) and restarts after the mark,
 * so nothing this reader was given is delivered again. That includes what can't be told apart: a
 * new stream holding entries at or below the mark but not the mark's id (or not its fields known
 * byte for byte, see digestOf()); with XADD's own ids, only entries added in the same ms as the
 * mark. The mark's entry may be gone from the marked stream (an XDEL, XACKDEL, a trim, or on Redis
 * 8.2+ an ACKED trim that keeps older entries), which is why a missing one proves nothing.
 */
const REGROUP = `
local key, group, mark, digest = KEYS[1], ARGV[1], ARGV[2], ARGV[3]
local function cmp(a, b)
  local am, as = string.match(a, '^(%d+)-(%d+)$')
  local bm, bs = string.match(b, '^(%d+)-(%d+)$')
  if #am ~= #bm then return #am < #bm and -1 or 1 end
  if am ~= bm then return am < bm and -1 or 1 end
  if #as ~= #bs then return #as < #bs and -1 or 1 end
  if as ~= bs then return as < bs and -1 or 1 end
  return 0
end
local function create(from, stream)
  local done = redis.pcall('XGROUP', 'CREATE', key, group, from, 'MKSTREAM')
  if type(done) == 'table' and done.err and string.sub(done.err, 1, 9) ~= 'BUSYGROUP' then
    return redis.error_reply(done.err)
  end
  return { from, stream }
end
if redis.call('EXISTS', key) == 0 then return create('0', 'deleted') end
local raw, info = redis.call('XINFO', 'STREAM', key), {}
for i = 1, #raw, 2 do info[raw[i]] = raw[i + 1] end
if cmp(info['last-generated-id'], mark) < 0 then return create('0', 'new') end
if digest ~= '' then
  local entry = redis.call('XRANGE', key, mark, mark)[1]
  if entry then
    local parts = {}
    for i, value in ipairs(entry[2]) do parts[i] = #value .. ':' .. value end
    if redis.sha1hex(table.concat(parts)) ~= digest then return create('0', 'new') end
  end
end
return create(mark, 'same')
`;

/**
 * SHA-1 of an entry's fields, each value as `<bytes>:<value>`, as the script hashes them; `''`
 * (unknown) when Bun's client couldn't give a value's bytes (it decodes invalid UTF-8 to U+FFFD).
 */
export function digestOf(fields: unknown): string {
  if (!Array.isArray(fields)) return '';

  const hasher = new Bun.CryptoHasher('sha1');

  for (const item of fields) {
    const value = String(item);

    if (value.includes('\uFFFD')) return '';

    hasher.update(`${Buffer.byteLength(value)}:`);
    hasher.update(value);
  }

  return hasher.digest('hex');
}

/**
 * Makes `group` again on `key`: past `mark` unless the stream is provably another, then from the
 * start. Without a mark it starts from the start; where the script can't run (an ACL without
 * scripting) it starts past the mark unchecked. Resolves to where (`'0'` or the mark's id), and
 * how a log says it.
 */
export async function regroup(
  client: RedisClient,
  key: string,
  group: string,
  mark: StreamMark | undefined,
): Promise<{ from: string; where: string }> {
  let unchecked = '';

  if (mark) {
    const [id, fields] = mark;

    try {
      const reply = (await client.send('EVAL', [
        REGROUP,
        '1',
        key,
        group,
        id,
        digestOf(fields),
      ])) as unknown;

      if (Array.isArray(reply) && reply[0] === id) return { from: id, where: `after ${id}` };

      if (Array.isArray(reply) && reply[0] === '0') {
        const why = reply[1] === 'deleted' ? 'its key was deleted' : 'a new stream';

        return { from: '0', where: `from the start (${why})` };
      }

      unchecked = `an unreadable reply: ${String(reply)}`;
    } catch (error) {
      unchecked = String((error as Error)?.message);
    }
  }

  const from = mark?.[0] ?? '0';

  await client.send('XGROUP', ['CREATE', key, group, from, 'MKSTREAM']).catch((error: unknown) => {
    if (!String((error as Error)?.message).startsWith('BUSYGROUP')) throw error;
  });

  return { from, where: mark ? `after ${from}, unchecked (${unchecked})` : 'from the start' };
}

/**
 * Where `group` is on `key` at open, as a mark (with the entry's fields if it is still there).
 * Best effort: unread, there is none.
 */
export async function groupMark(
  client: RedisClient,
  key: string,
  group: string,
): Promise<StreamMark | undefined> {
  const groups = (await client.send('XINFO', ['GROUPS', key]).catch(() => undefined)) as unknown;
  const at = Array.isArray(groups)
    ? groups.map(pairs).find((g) => g.name === group)?.['last-delivered-id']
    : undefined;

  if (typeof at !== 'string' || at === '0-0') return undefined;

  const entry = (await client.send('XRANGE', [key, at, at]).catch(() => undefined)) as
    Array<[string, unknown]> | undefined;

  return [at, entry?.[0]?.[1]];
}

/** A reply that is a map, as RESP3 (an object) or RESP2 (a flat array) gives it. */
function pairs(reply: unknown): Record<string, unknown> {
  if (!Array.isArray(reply))
    return typeof reply === 'object' && reply !== null ? (reply as Record<string, unknown>) : {};

  const out: Record<string, unknown> = Object.create(null);

  for (let i = 0; i + 1 < reply.length; i += 2) out[String(reply[i])] = reply[i + 1];

  return out;
}
