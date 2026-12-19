/**
 * Lua scripts behind RedisStore's tags. A script runs atomically, so a write and an
 * invalidation never interleave. Bun's RedisClient has no scripting method; RedisStore runs
 * them with `send('EVAL', ...)`.
 *
 * Layout, for a key K:
 * - each tag's members: a sorted set of keys scored by when they expire (ms since the epoch,
 *   FOREVER for no expiry), so expired members are dropped on each write to the tag;
 * - K's tags: a set at '@tagk:' .. K (K includes the cache's prefix), so a delete or a write
 *   without them takes K out of its old tags;
 * - each tag's last invalidation: a unique token, for stamps.
 *
 * A write and a delete declare every key they touch but K's old tags (read from K's tag
 * list); an invalidation touches the members it reads from the tag. Redis Cluster would
 * refuse those; Bun's client doesn't support Cluster either.
 */

/** Removes K from the tags it was stored under. Expects `key` (K) and `index` as locals. */
const UNLINK = `
for _, set in ipairs(redis.call('SMEMBERS', index)) do redis.call('ZREM', set, key) end
redis.call('DEL', index)
`;

/**
 * Stores K under its tags (none: a plain write that leaves its old tags).
 * KEYS: K, K's tag list ('@tagk:' .. K), then the n members keys, then the n version keys.
 * ARGV: the value, the TTL in ms (0 = none), the stamp, '1' when the stamp is checked.
 * Returns 1, or 0 (nothing written) when a tag was invalidated since the stamp.
 *
 * The tags are written before K, so a script cut short leaves at worst a tag naming a key
 * that isn't there, never a key outside its tags. A tag's set expires with its
 * longest-lived member.
 */
export const SET_TAGGED = `
local key = KEYS[1]
local index = KEYS[2]
local n = (#KEYS - 2) / 2
if ARGV[4] == '1' then
  local now = {}
  for i = 1, n do now[i] = redis.call('GET', KEYS[n + 2 + i]) or '' end
  if table.concat(now, ',') ~= ARGV[3] then return 0 end
end
local FOREVER = 9007199254740991
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local ttl = tonumber(ARGV[2])
local score = FOREVER
if ttl > 0 then score = now + ttl end
${UNLINK}
for i = 3, n + 2 do
  local set = KEYS[i]
  redis.call('ZADD', set, score, key)
  redis.call('ZREMRANGEBYSCORE', set, '-inf', now)
  local last = tonumber(redis.call('ZRANGE', set, -1, -1, 'WITHSCORES')[2])
  if last >= FOREVER then redis.call('PERSIST', set) else redis.call('PEXPIREAT', set, last) end
  redis.call('SADD', index, set)
end
if n > 0 and ttl > 0 then redis.call('PEXPIRE', index, ttl) end
if ttl > 0 then
  redis.call('SET', key, ARGV[1], 'PX', ttl)
else
  redis.call('SET', key, ARGV[1])
end
return 1
`;

/**
 * Deletes K and takes it out of its tags. KEYS: K, K's tag list. Returns 1 when K existed.
 */
export const DEL_TAGGED = `
local key = KEYS[1]
local index = KEYS[2]
${UNLINK}
return redis.call('DEL', key)
`;

/**
 * Records an invalidation of each tag (a new token) and deletes its members, taking each out
 * of its other tags too.
 * KEYS: the n members keys, then the n version keys. ARGV: the tokens' TTL in ms, the token.
 * Returns how many keys were deleted.
 */
export const INVALIDATE_TAGS = `
local n = #KEYS / 2
local deleted = 0
for i = 1, n do
  redis.call('SET', KEYS[n + i], ARGV[2], 'PX', ARGV[1])
  for _, key in ipairs(redis.call('ZRANGE', KEYS[i], 0, -1)) do
    local index = '@tagk:' .. key
    ${UNLINK}
    deleted = deleted + redis.call('DEL', key)
  end
  redis.call('DEL', KEYS[i])
end
return deleted
`;

/**
 * How long a tag's last invalidation token is kept, in ms. A stamp only has to outlive one
 * computation (a wrap()'s fn): a token that expires after a stamp read it no longer matches,
 * so the write is skipped, which is safe; only a computation running longer than this could
 * miss an invalidation.
 */
export const TAG_VERSION_TTL_MS = 24 * 60 * 60 * 1000;
